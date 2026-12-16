import { describe, expect, test } from 'bun:test';

import { defaultConfig, parseConfig } from '../kernel/config.ts';
import {
  NOT_ON_WORKERS,
  URL_REFUSED,
  credentialsFor,
  withOperatorLimits,
  workersIssues,
} from './settings-rules.ts';

const ORIGIN = 'https://yaah.example.workers.dev';

function keysOf(raw: Record<string, unknown>, code: string): string[] {
  return workersIssues(raw, ORIGIN)
    .filter((issue) => issue.code === code)
    .map((issue) => issue.key);
}

describe('workersIssues: settings not on Workers', () => {
  test.each([
    [{ composition: 'server' }, 'composition'],
    [{ durable: { mode: 'temporal-embedded' } }, 'durable.mode'],
    [{ durable: { temporal: { address: 'x:7233' } } }, 'durable.temporal'],
    [{ data_dir: '/tmp/yaah' }, 'data_dir'],
    [{ o11y: { log_file: 'yaah.log' } }, 'o11y.log_file'],
    [{ o11y: { otlp_endpoint: 'https://otel.example' } }, 'o11y.otlp_endpoint'],
    [
      { o11y: { langfuse: { host: 'h', public_key_env: 'A', secret_key_env: 'B' } } },
      'o11y.langfuse',
    ],
    [{ skills: { paths: ['./skills'] } }, 'skills.paths'],
    [{ plugins: [{ path: './p' }] }, 'plugins'],
    [
      { mcp: { servers: [{ id: 'fs', transport: 'stdio', command: 'fs' }] } },
      'mcp.servers.0.command',
    ],
    [{ server: { port: 8080 } }, 'server.port'],
    [{ server: { host: '0.0.0.0' } }, 'server.host'],
    [{ server: { trust_proxy: true } }, 'server.trust_proxy'],
    [{ overrides: [{ id: 'core', name: './mine.ts' }] }, 'overrides.0.name'],
  ])('%o is refused by name', (raw, key) => {
    expect(keysOf(raw, NOT_ON_WORKERS)).toEqual([key]);
  });

  test('the settings that apply on Workers pass', () => {
    const raw = {
      composition: 'workers',
      durable: { mode: 'none' },
      server: { allowed_origins: ['https://a.example'] },
      overrides: [{ id: 'core', disabled: true }],
      mcp: { servers: [{ id: 'm', transport: 'http', url: 'https://mcp.example/mcp' }] },
    };
    expect(workersIssues(raw, ORIGIN)).toEqual([]);
  });

  test('every invalid key is reported, not just the first', () => {
    const issues = workersIssues({ data_dir: 'x', server: { port: 1 } }, ORIGIN);
    expect(issues.map((issue) => issue.key)).toEqual(['data_dir', 'server.port']);
    expect(issues[0]?.message).toContain('data_dir');
  });
});

describe('workersIssues: URLs', () => {
  const urlKeys = (url: string): string[] =>
    keysOf(
      {
        providers: { openai: { base_url: url }, compatible: [{ id: 'c', base_url: url }] },
        mcp: { servers: [{ id: 'm', transport: 'http', url }] },
        agents: [{ id: 'a', card_url: url }],
      },
      URL_REFUSED,
    );

  test('an https URL elsewhere is allowed', () => {
    expect(urlKeys('https://api.example.com/v1')).toEqual([]);
  });

  test.each(['http://api.example.com/v1', `${ORIGIN}/a2a`, 'not a url'])('%s is refused', (url) => {
    expect(urlKeys(url)).toEqual([
      'providers.openai.base_url',
      'providers.compatible.0.base_url',
      'mcp.servers.0.url',
      'agents.0.card_url',
    ]);
  });
});

describe('withOperatorLimits', () => {
  const operator = { maxOpenTasksPerCaller: 5, maxRequestsPerMinute: 60 };

  test('a user cannot raise an operator limit', () => {
    const config = parseConfig(
      '[limits]\nmax_open_tasks_per_caller = 500\nmax_requests_per_minute = 9000\nmax_iterations = 7',
      'config.toml',
    );
    const { limits } = withOperatorLimits(config, operator);
    expect(limits.maxOpenTasksPerCaller).toBe(5);
    expect(limits.maxRequestsPerMinute).toBe(60);
    expect(limits.maxIterations).toBe(7);
  });

  test('a user may lower one', () => {
    const config = parseConfig('[limits]\nmax_requests_per_minute = 10', 'config.toml');
    expect(withOperatorLimits(config, operator).limits.maxRequestsPerMinute).toBe(10);
  });
});

describe('credentialsFor', () => {
  test('unknown credential names are dropped', () => {
    const config = parseConfig(
      '[[providers.compatible]]\nid = "r"\nbase_url = "https://r.example"\napi_key_env = "ROUTER_KEY"',
      'config.toml',
    );
    const given = { OPENAI_API_KEY: 'o', ROUTER_KEY: 'r', STRAY: 's' };
    expect(credentialsFor(config, given)).toEqual({ OPENAI_API_KEY: 'o', ROUTER_KEY: 'r' });
  });

  test('a renamed api_key_env is the name kept', () => {
    const config = parseConfig('[providers.openai]\napi_key_env = "MY_OPENAI"', 'config.toml');
    expect(credentialsFor(config, { OPENAI_API_KEY: 'o', MY_OPENAI: 'm' })).toEqual({
      MY_OPENAI: 'm',
    });
    expect(credentialsFor(defaultConfig(), {})).toEqual({});
  });
});
