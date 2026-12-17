import { afterEach, describe, expect, test } from 'bun:test';
import { Context } from 'cordis';

import { defaultConfig } from '../../kernel/config.ts';
import { REDACTED, Redactor } from '../../kernel/redactor.ts';
import * as consoleLogger from './console-logger.ts';

const KEY = 'sk-request-key-0123456789';

// Swapped by hand: `spyOn` is bun-only, and this file also runs under vitest (test:node).
const originalLog = console.log;
afterEach(() => {
  console.log = originalLog;
});

async function started(level: 'info' | 'warn'): Promise<{ ctx: Context; lines: string[] }> {
  const lines: string[] = [];
  console.log = (line: string): void => {
    lines.push(line);
  };
  const config = defaultConfig();
  const ctx = new Context();
  ctx.provide('config', { ...config, o11y: { ...config.o11y, logLevel: level } });
  ctx.provide('redactor', new Redactor([KEY]));
  await ctx.use(consoleLogger);
  return { ctx, lines };
}

describe('console logger', () => {
  test('runs on Workers and in a browser', () => {
    expect(consoleLogger.runtime).toEqual(['browser', 'workers']);
  });

  test('a registered key in a log line or error is redacted', async () => {
    const { ctx, lines } = await started('info');
    const error = new Error(`provider said: bad key ${KEY}`);
    ctx.log.record('llm.invoked', { note: `key=${KEY}` });
    ctx.log.record('harness.event', { error: error.message }, 'error');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).not.toContain(KEY);
      expect(line).toContain(REDACTED);
      expect(line.endsWith('\n')).toBe(false);
    }
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({ level: 'error', type: 'harness.event' });
  });

  test('writes at the configured level only', async () => {
    const { ctx, lines } = await started('warn');
    ctx.log.record('llm.invoked');
    ctx.log.record('task.stalled', {}, 'warn');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ type: 'task.stalled' });
  });
});
