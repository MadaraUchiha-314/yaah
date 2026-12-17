import { describe, expect, test } from 'bun:test';

import {
  BROWSER_HEADER,
  CONFIG_HEADER,
  CREDENTIALS_HEADER,
  HeaderError,
  encodeHeader,
  objectName,
  readSettingsHeaders,
  settingsDigest,
} from './headers.ts';

const KEY = encodeBytes(new Uint8Array(32).fill(7));
const SECRET = 'sk-test-0123456789abcdef';

function encodeBytes(bytes: Uint8Array): string {
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function headers(values: Record<string, string>): Headers {
  return new Headers({ [BROWSER_HEADER]: KEY, ...values });
}

function refusal(values: Record<string, string>): HeaderError {
  try {
    readSettingsHeaders(new Headers(values));
  } catch (error) {
    if (error instanceof HeaderError) {
      return error;
    }
    throw error;
  }
  throw new Error('not refused');
}

describe('readSettingsHeaders', () => {
  test('decodes the browser key, the configuration and the credentials', () => {
    const settings = readSettingsHeaders(
      headers({
        [CONFIG_HEADER]: encodeHeader('[model]\nllm = "openai/é"\n'),
        [CREDENTIALS_HEADER]: encodeHeader(JSON.stringify({ OPENAI_API_KEY: SECRET })),
      }),
    );
    expect(settings).toEqual({
      browserKey: KEY,
      configText: '[model]\nllm = "openai/é"\n',
      credentials: { OPENAI_API_KEY: SECRET },
    });
  });

  test('absent settings mean the defaults and no keys', () => {
    expect(readSettingsHeaders(headers({}))).toEqual({
      browserKey: KEY,
      configText: undefined,
      credentials: {},
    });
  });

  test.each([
    ['missing', {}],
    ['too short', { [BROWSER_HEADER]: KEY.slice(1) }],
    ['not base64url', { [BROWSER_HEADER]: `${KEY.slice(1)}+` }],
  ])('a %s browser key is refused', (_name, values) => {
    const error = refusal(values);
    expect(error.code).toBe('request.no-browser-key');
    expect(error.status).toBe(400);
  });

  test.each([
    [BROWSER_HEADER, 64],
    [CONFIG_HEADER, 32 * 1024],
    [CREDENTIALS_HEADER, 8 * 1024],
  ])('%s over its cap is refused', (header, cap) => {
    const error = refusal({ [BROWSER_HEADER]: KEY, [header]: 'A'.repeat(cap + 1) });
    expect(error.message).toContain(header);
    expect(error.code).toBe('request.header-too-large');
    expect(error.status).toBe(413);
  });

  test.each([
    ['not base64url', CONFIG_HEADER, '***', 'request.bad-config'],
    ['not UTF-8', CONFIG_HEADER, encodeBytes(new Uint8Array([0xff, 0xfe])), 'request.bad-config'],
    ['not JSON', CREDENTIALS_HEADER, encodeHeader(`{${SECRET}`), 'request.bad-credentials'],
    ['a list', CREDENTIALS_HEADER, encodeHeader(`["${SECRET}"]`), 'request.bad-credentials'],
    [
      'nested',
      CREDENTIALS_HEADER,
      encodeHeader(`{"A":{"B":"${SECRET}"}}`),
      'request.bad-credentials',
    ],
    ['a number value', CREDENTIALS_HEADER, encodeHeader('{"A":1}'), 'request.bad-credentials'],
  ])('a header that is %s is refused without its value', (_name, header, value, code) => {
    const error = refusal({ [BROWSER_HEADER]: KEY, [header]: value });
    expect(error.code).toBe(code);
    expect(error.message).toContain(header);
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain(SECRET);
  });
});

describe('settingsDigest', () => {
  test('changes with the configuration or a key, not with key order', async () => {
    const base = await settingsDigest('a = 1', { A: 'x', B: 'y' });
    expect(base).toMatch(/^[0-9a-f]{64}$/u);
    expect(await settingsDigest('a = 1', { B: 'y', A: 'x' })).toBe(base);
    expect(await settingsDigest('a = 2', { A: 'x', B: 'y' })).not.toBe(base);
    expect(await settingsDigest('a = 1', { A: 'x', B: 'z' })).not.toBe(base);
    expect(await settingsDigest(undefined, {})).not.toBe(await settingsDigest('', { '': '' }));
  });
});

describe('objectName', () => {
  test('differs by store and holds no browser key', async () => {
    const production = await objectName('production', KEY);
    expect(production).toMatch(/^production:[0-9a-f]{64}$/u);
    expect(production).not.toContain(KEY);
    expect(await objectName('preview', KEY)).not.toBe(production);
  });
});
