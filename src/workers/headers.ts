/**
 * The settings headers of the workers build: the browser key, the user's `config.toml`
 * and their keys, each base64url-encoded. A malformed or oversized header is refused,
 * never ignored, and no error names a header's value.
 *
 * Pure: WebCrypto, `atob` and `TextDecoder` only, so the Worker and the web chat share it.
 */
import type { Credentials } from '../kernel/credentials.ts';
import { YaahError } from '../kernel/yaah-error.ts';
import { t } from '../kernel/strings.ts';

export const BROWSER_HEADER = 'x-yaah-browser';
export const CONFIG_HEADER = 'x-yaah-config';
export const CREDENTIALS_HEADER = 'x-yaah-credentials';

/** Size caps in bytes, by header. */
const CAPS: Readonly<Record<string, number>> = {
  [BROWSER_HEADER]: 64,
  [CONFIG_HEADER]: 32 * 1024,
  [CREDENTIALS_HEADER]: 8 * 1024,
};

/** The browser key is 256 random bits. */
const KEY_BYTES = 32;

const BASE64URL = /^[A-Za-z0-9_-]*$/u;

/** A settings header that is missing, malformed or oversized. */
export class HeaderError extends YaahError {
  /** The HTTP status to answer with: 413 for an oversized header, else 400. */
  readonly status: 400 | 413;

  constructor(code: string, header: string, status: 400 | 413 = 400) {
    super(code, t(`error.${code}`, { header, limit: CAPS[header] ?? 0 }));
    this.status = status;
  }
}

/** The settings a request carries. */
export interface SettingsHeaders {
  readonly browserKey: string;
  /** The user's `config.toml`; undefined means the checked-in defaults. */
  readonly configText: string | undefined;
  readonly credentials: Credentials;
}

function toBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** The bytes of canonical, unpadded base64url `value`, or null. */
function fromBase64url(value: string): Uint8Array | null {
  if (!BASE64URL.test(value) || value.length % 4 === 1) {
    return null;
  }
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(binary, (char: string) => char.codePointAt(0) ?? 0);
  // A non-canonical encoding (stray low bits) would give two spellings of one key.
  return toBase64url(bytes) === value ? bytes : null;
}

/** Base64url (unpadded) of the UTF-8 of `text`: how the web chat writes a settings header. */
export function encodeHeader(text: string): string {
  return toBase64url(new TextEncoder().encode(text));
}

/** The header's value, capped; undefined when absent. */
function capped(headers: Headers, header: string): string | undefined {
  const value = headers.get(header) ?? undefined;
  if (value !== undefined && value.length > (CAPS[header] ?? 0)) {
    throw new HeaderError('request.header-too-large', header, 413);
  }
  return value;
}

/** Decodes base64url UTF-8 text, or refuses with `code`. */
function decodeText(value: string, header: string, code: string): string {
  const bytes = fromBase64url(value);
  try {
    if (bytes !== null) {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    }
  } catch {
    // Not UTF-8: refused below.
  }
  throw new HeaderError(code, header);
}

function parseCredentials(value: string): Credentials {
  const code = 'request.bad-credentials';
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeText(value, CREDENTIALS_HEADER, code));
  } catch {
    throw new HeaderError(code, CREDENTIALS_HEADER);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HeaderError(code, CREDENTIALS_HEADER);
  }
  const entries = Object.entries(parsed);
  const strings = entries.filter(
    (entry: [string, unknown]): entry is [string, string] => typeof entry[1] === 'string',
  );
  if (strings.length !== entries.length) {
    throw new HeaderError(code, CREDENTIALS_HEADER);
  }
  return Object.fromEntries(strings);
}

/**
 * Reads and checks the settings headers.
 *
 * @throws HeaderError `request.header-too-large` (413) for a header over its cap,
 *   `request.no-browser-key` for a missing or malformed browser key,
 *   `request.bad-config` and `request.bad-credentials` for undecodable settings.
 */
export function readSettingsHeaders(headers: Headers): SettingsHeaders {
  const browserKey = capped(headers, BROWSER_HEADER);
  if (browserKey === undefined || fromBase64url(browserKey)?.length !== KEY_BYTES) {
    throw new HeaderError('request.no-browser-key', BROWSER_HEADER);
  }
  const config = capped(headers, CONFIG_HEADER);
  const credentials = capped(headers, CREDENTIALS_HEADER);
  return {
    browserKey,
    configText:
      config === undefined ? undefined : decodeText(config, CONFIG_HEADER, 'request.bad-config'),
    credentials: credentials === undefined ? {} : parseCredentials(credentials),
  };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte: number) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** A digest of a caller's configuration and keys: same settings, same digest. Memory only. */
export function settingsDigest(
  configText: string | undefined,
  credentials: Credentials,
): Promise<string> {
  const sorted = Object.entries(credentials).toSorted(
    ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : 1),
  );
  return sha256Hex(JSON.stringify([configText ?? null, sorted]));
}

/** The session object's name: the store, then the browser key's digest, never the key. */
export async function objectName(store: string, browserKey: string): Promise<string> {
  return `${store}:${await sha256Hex(browserKey)}`;
}
