import { describe, expect, test } from 'bun:test';

import { encodeHeader } from '../../../../workers/headers.ts';
import type { AskToken } from './store.ts';
import {
  BROWSER_KEY_ENTRY,
  CONFIG_ENTRY,
  KEYS_ENTRY,
  TOKEN_ENTRY,
  browserKey,
  forgetSettings,
  fromToml,
  getIn,
  hasModel,
  keyNames,
  loadSettings,
  saveSettings,
  settingsFetch,
  settingsHeaders,
  settingsIssues,
  toToml,
  withValue,
} from './store.ts';

/** A `Storage` over a map, as `localStorage` and `sessionStorage` behave. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => [...items.keys()][index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  };
}

const ORIGIN = 'https://yaah.example';
const TOML = `[model]
llm = "scripted/m"

[[providers.compatible]]
id = "scripted"
base_url = "https://llm.test/v1"
api_key_env = "SCRIPTED_KEY"
models = ["m"]
`;

function decode(value: string | undefined): string {
  return new TextDecoder().decode(
    Uint8Array.from(
      atob((value ?? '').replaceAll('-', '+').replaceAll('_', '/')),
      (char) => char.codePointAt(0) ?? 0,
    ),
  );
}

describe('web settings store', () => {
  /**
   * Feature: Workers build
   * Scenario: Settings and TOML are one document; the export holds no key
   * Requirement: docs/specs/issue-14/requirements.md R5.2
   */
  test('settings round-trip through TOML, and the export holds no key', () => {
    const storage = memoryStorage();
    const doc = fromToml(TOML);
    expect(fromToml(toToml(doc))).toEqual(doc);
    saveSettings(storage, { doc, keys: { SCRIPTED_KEY: 'sk-test-issue14', EMPTY: '' } });
    expect(storage.getItem(CONFIG_ENTRY)).not.toContain('sk-test-issue14');
    expect(loadSettings(storage)).toEqual({ doc, keys: { SCRIPTED_KEY: 'sk-test-issue14' } });
    expect(hasModel(doc)).toBe(true);
    expect(hasModel({})).toBe(false);
    forgetSettings(storage);
    expect([storage.getItem(CONFIG_ENTRY), storage.getItem(KEYS_ENTRY)]).toEqual([null, null]);
  });

  test('stored settings that do not parse read as none', () => {
    const storage = memoryStorage();
    storage.setItem(CONFIG_ENTRY, '[model');
    storage.setItem(KEYS_ENTRY, '[1]');
    expect(loadSettings(storage)).toEqual({ doc: {}, keys: {} });
    storage.setItem(KEYS_ENTRY, '{');
    expect(loadSettings(storage).keys).toEqual({});
  });

  test('the browser key is 256 random bits, made once', () => {
    const storage = memoryStorage();
    const key = browserKey(storage);
    expect(key).toMatch(/^[\w-]{43}$/u);
    expect(browserKey(storage)).toBe(key);
    expect(storage.getItem(BROWSER_KEY_ENTRY)).toBe(key);
  });

  /**
   * Feature: Workers build
   * Scenario: Every request carries the settings headers, and only the keys the configuration names
   * Requirement: docs/specs/issue-14/requirements.md R5.5
   */
  test('the headers carry the browser key, the configuration and only the named keys', () => {
    const storage = memoryStorage();
    expect(Object.keys(settingsHeaders(storage))).toEqual(['x-yaah-browser']);
    saveSettings(storage, {
      doc: fromToml(TOML),
      keys: { SCRIPTED_KEY: 'sk-test-issue14', UNUSED_KEY: 'other' },
    });
    const headers = settingsHeaders(storage);
    expect(headers['x-yaah-config']).toBe(encodeHeader(toToml(fromToml(TOML))));
    expect(JSON.parse(decode(headers['x-yaah-credentials']))).toEqual({
      SCRIPTED_KEY: 'sk-test-issue14',
    });
    storage.setItem(CONFIG_ENTRY, '[limits]\nmax_iterations = 0\n');
    expect(settingsHeaders(storage)['x-yaah-credentials']).toBeUndefined();
    storage.setItem(CONFIG_ENTRY, '[model');
    expect(settingsHeaders(storage)['x-yaah-credentials']).toBeUndefined();
  });

  test('every key at fault is named: schema first, then the workers rules', () => {
    const doc = fromToml(`data_dir = "/tmp"
[limits]
max_iterations = 0
[[providers.compatible]]
id = "p"
base_url = "http://llm.test"
[[mcp.servers]]
id = "files"
transport = "stdio"
command = "npx"
`);
    expect(settingsIssues(doc, ORIGIN).map((issue) => issue.key)).toEqual([
      'limits.max_iterations',
      'data_dir',
      'mcp.servers.0.command',
      'providers.compatible.0.base_url',
    ]);
    expect(settingsIssues(fromToml(TOML), ORIGIN)).toEqual([]);
  });

  test('the keys the configuration names, each once', () => {
    expect(keyNames(fromToml(TOML))).toEqual([
      { name: 'OPENAI_API_KEY', where: 'providers.openai' },
      { name: 'ANTHROPIC_API_KEY', where: 'providers.anthropic' },
      { name: 'SCRIPTED_KEY', where: 'providers.compatible.0' },
    ]);
    const named = fromToml('[providers.openai]\napi_key_env = "MINE"\n');
    expect(keyNames(named)[0]).toEqual({ name: 'MINE', where: 'providers.openai' });
  });

  test('a value set or cleared at a path; an emptied table goes', () => {
    const doc = withValue({}, ['limits', 'max_iterations'], 5);
    expect(doc).toEqual({ limits: { max_iterations: 5 } });
    expect(withValue(doc, ['limits', 'max_iterations'], undefined)).toEqual({});
    const list = withValue({ agents: [{ id: 'a' }] }, ['agents', '0', 'id'], 'b');
    expect(list).toEqual({ agents: [{ id: 'b' }] });
    expect(getIn(list, ['agents', '0', 'id'])).toBe('b');
    expect(getIn(list, ['agents', '0', 'id', 'x'])).toBeUndefined();
  });
});

describe('the settings fetch', () => {
  /**
   * Feature: Workers build
   * Scenario: The access token is asked for on auth.token, kept for the session, and the request retried
   * Requirement: docs/specs/issue-14/requirements.md R6.4
   */
  test('asks for the token on auth.token, keeps it and retries', async () => {
    const storage = memoryStorage();
    const session = memoryStorage();
    const seen: (string | null)[] = [];
    const fetchImpl = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const authorization = new Headers(init?.headers).get('authorization');
      seen.push(authorization);
      return Promise.resolve(
        authorization === 'Bearer right'
          ? Response.json({ ok: true })
          : Response.json({ code: 'auth.token' }, { status: 401 }),
      );
    };
    const asked: boolean[] = [];
    const answers = ['wrong', 'right'];
    const ask: AskToken = (rejected) => {
      asked.push(rejected);
      return Promise.resolve(answers.shift() ?? null);
    };
    const response = await settingsFetch(
      fetchImpl,
      storage,
      session,
      ask,
    )('https://x/a2a', {
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual([null, 'Bearer wrong', 'Bearer right']);
    expect(asked).toEqual([false, true]);
    expect(session.getItem(TOKEN_ENTRY)).toBe('right');
  });

  test('gives the refusal back when the user declines, and passes other answers through', async () => {
    const refusal = (): Promise<Response> =>
      Promise.resolve(Response.json({ code: 'auth.token' }, { status: 401 }));
    const declined = await settingsFetch(refusal, memoryStorage(), memoryStorage(), () =>
      Promise.resolve(null),
    )('https://x/a2a');
    expect(declined.status).toBe(401);
    const other = (): Promise<Response> => Promise.resolve(new Response('no', { status: 401 }));
    const plain = await settingsFetch(other, memoryStorage(), memoryStorage(), () =>
      Promise.reject(new Error('not asked')),
    )('https://x/a2a');
    expect(await plain.text()).toBe('no');
  });
});
