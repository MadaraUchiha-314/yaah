/**
 * The web chat's settings on the workers build, kept in this browser only.
 *
 * - `localStorage` holds the configuration (TOML) and the keys (JSON) as two entries, and
 *   the browser key, made once with `crypto.getRandomValues`.
 * - `sessionStorage` holds the access token, for this browser session.
 * - Every API request carries them as headers ({@link settingsFetch}): the browser key,
 *   the configuration, and the keys the configuration names, no other.
 *
 * The settings are a parsed TOML document (snake_case, as written), so the form, the TOML
 * view and the rules read one value. Pure, apart from the storages it is given.
 */
import { parse, stringify } from 'smol-toml';

import { configIssues, validateConfig } from '../../../../kernel/config-schema.ts';
import { t } from '../../../../kernel/strings.ts';
import {
  BROWSER_HEADER,
  CONFIG_HEADER,
  CREDENTIALS_HEADER,
  encodeHeader,
} from '../../../../workers/headers.ts';
import { URL_REFUSED, credentialsFor, workersIssues } from '../../../../workers/settings-rules.ts';

export const CONFIG_ENTRY = 'yaah.settings.config';
export const KEYS_ENTRY = 'yaah.settings.keys';
export const BROWSER_KEY_ENTRY = 'yaah.browser-key';
export const TOKEN_ENTRY = 'yaah.access-token';

/** A parsed `config.toml`. */
export type Doc = Readonly<Record<string, unknown>>;
/** Secret name to value. */
export type Keys = Readonly<Record<string, string>>;

/** The settings of this browser. */
export interface Settings {
  readonly doc: Doc;
  readonly keys: Keys;
}

/** One key to fix, with what is wrong. */
export interface Issue {
  /** The dotted, snake_case key, as written in the file; empty for the whole document. */
  readonly key: string;
  readonly message: string;
}

/** A secret the configuration names, and the setting that names it. */
export interface KeyName {
  readonly name: string;
  readonly where: string;
}

function isTable(value: unknown): value is Doc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The document of TOML `text`. @throws Error when it does not parse. */
export function fromToml(text: string): Doc {
  return parse(text);
}

/** `doc` as TOML: the export, which holds no key because the document never does. */
export function toToml(doc: Doc): string {
  return stringify(doc);
}

function readKeys(text: string | null): Keys {
  try {
    const parsed: unknown = JSON.parse(text ?? '{}');
    return isTable(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry: [string, unknown]): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {};
  } catch {
    return {};
  }
}

/** The stored settings; a stored configuration that no longer parses reads as none. */
export function loadSettings(storage: Storage): Settings {
  let doc: Doc = {};
  try {
    doc = fromToml(storage.getItem(CONFIG_ENTRY) ?? '');
  } catch {
    // Set by hand to something else: start again from the defaults.
  }
  return { doc, keys: readKeys(storage.getItem(KEYS_ENTRY)) };
}

/** Stores the settings; an empty key is not kept. */
export function saveSettings(storage: Storage, settings: Settings): void {
  storage.setItem(CONFIG_ENTRY, toToml(settings.doc));
  const keys = Object.entries(settings.keys).filter(([, value]: [string, string]) => value !== '');
  storage.setItem(KEYS_ENTRY, JSON.stringify(Object.fromEntries(keys)));
}

/** "Forget settings": both entries go; the browser key and its tasks stay. */
export function forgetSettings(storage: Storage): void {
  storage.removeItem(CONFIG_ENTRY);
  storage.removeItem(KEYS_ENTRY);
}

/** Whether the document names a model; until it does, the chat opens Settings. */
export function hasModel(doc: Doc): boolean {
  const model = doc['model'];
  return isTable(model) && typeof model['llm'] === 'string' && model['llm'] !== '';
}

/** This browser's key: 256 random bits, base64url, made on first use and kept. */
export function browserKey(storage: Storage): string {
  const stored = storage.getItem(BROWSER_KEY_ENTRY);
  if (stored !== null) {
    return stored;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
  storage.setItem(BROWSER_KEY_ENTRY, key);
  return key;
}

/** What the screen says about one refused key. */
function workersMessage(key: string, code: string): string {
  if (code === URL_REFUSED) {
    return t('web.settings.issue.url-refused');
  }
  return /^mcp\.servers\.\d+\.(?:command|transport)$/u.test(key)
    ? t('web.settings.issue.stdio')
    : t('web.settings.issue.not-on-workers');
}

/**
 * Every key of `doc` to fix before it is saved: the schema the other builds use, then the
 * workers rules the Worker applies (`settings-rules.ts`), for a Worker at `origin`.
 */
export function settingsIssues(doc: Doc, origin: string): Issue[] {
  const schema = configIssues(doc).map((issue): Issue => ({
    key: issue.key,
    message: issue.reason,
  }));
  const workers = workersIssues(doc, origin).map((issue): Issue => ({
    key: issue.key,
    message: workersMessage(issue.key, issue.code),
  }));
  return [...schema, ...workers];
}

/** Every `*_env` name in `value`, with the dotted key of the table that holds it. */
function envNames(value: unknown, path: string, found: KeyName[]): KeyName[] {
  if (typeof value !== 'object' || value === null) {
    return found;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key.endsWith('_env') && typeof item === 'string' && item !== '') {
      found.push({ name: item, where: path });
    } else {
      envNames(item, path === '' ? key : `${path}.${key}`, found);
    }
  }
  return found;
}

/**
 * The secrets the configuration names, one field each in Keys: the two providers' (named
 * by default when not set), then every other `*_env` key. A name appears once.
 */
export function keyNames(doc: Doc): KeyName[] {
  const providers = isTable(doc['providers']) ? doc['providers'] : {};
  const named = (id: string, fallback: string): KeyName => {
    const table = providers[id];
    const name = isTable(table) ? table['api_key_env'] : undefined;
    return { name: typeof name === 'string' ? name : fallback, where: `providers.${id}` };
  };
  const all = [
    named('openai', 'OPENAI_API_KEY'),
    named('anthropic', 'ANTHROPIC_API_KEY'),
    ...envNames(doc, '', []),
  ];
  return all.filter(
    (entry: KeyName, index: number) =>
      all.findIndex((other: KeyName) => other.name === entry.name) === index,
  );
}

/** The settings headers of a request: the browser key, the configuration and its keys. */
export function settingsHeaders(storage: Storage): Record<string, string> {
  const text = storage.getItem(CONFIG_ENTRY) ?? '';
  let credentials: Keys = {};
  try {
    const checked = validateConfig(fromToml(text));
    // Only the names the configuration refers to leave the browser; a configuration that
    // does not validate sends none, and the Worker names its fault.
    credentials = checked.ok
      ? credentialsFor(checked.config, readKeys(storage.getItem(KEYS_ENTRY)))
      : {};
  } catch {
    // Not TOML: as above.
  }
  return {
    [BROWSER_HEADER]: browserKey(storage),
    ...(text === '' ? {} : { [CONFIG_HEADER]: encodeHeader(text) }),
    ...(Object.keys(credentials).length === 0
      ? {}
      : { [CREDENTIALS_HEADER]: encodeHeader(JSON.stringify(credentials)) }),
  };
}

/** Asks the user for the access token; null when they decline. */
export type AskToken = (rejected: boolean) => Promise<string | null>;

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

async function refusesToken(response: Response): Promise<boolean> {
  if (response.status !== 401) {
    return false;
  }
  try {
    const body: unknown = await response.clone().json();
    return isTable(body) && body['code'] === 'auth.token';
  } catch {
    return false;
  }
}

/**
 * `fetchImpl` with the settings headers and the access token on every request. On an
 * `auth.token` refusal it asks for the token, keeps it for the session and sends the
 * request again, until the token is accepted or the user declines.
 */
export function settingsFetch(
  fetchImpl: Fetch,
  storage: Storage,
  session: Storage,
  askToken: AskToken,
): Fetch {
  return async (input, init) => {
    for (;;) {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(settingsHeaders(storage))) {
        headers.set(name, value);
      }
      const token = session.getItem(TOKEN_ENTRY);
      if (token !== null) {
        headers.set('authorization', `Bearer ${token}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- each try waits for the answer to the last
      const response = await fetchImpl(input, { ...init, headers });
      // oxlint-disable-next-line no-await-in-loop -- as above
      if (!(await refusesToken(response))) {
        return response;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const next = await askToken(token !== null);
      if (next === null) {
        return response;
      }
      session.setItem(TOKEN_ENTRY, next);
    }
  };
}

/** The value at `path` in `value`, or undefined. */
export function getIn(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    current = Reflect.get(current, key);
  }
  return current;
}

/**
 * `value` with `next` at `path`, copied, never changed in place. Undefined removes the key,
 * and a table left empty goes too, so the TOML holds only what the user set.
 */
export function setIn(value: unknown, path: readonly string[], next: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) {
    return next;
  }
  if (Array.isArray(value)) {
    const copy = Array.from(value, (item: unknown) => item);
    copy[Number(key)] = setIn(copy[Number(key)], rest, next);
    return copy;
  }
  const table: Record<string, unknown> = { ...(isTable(value) ? value : {}) };
  const child = setIn(table[key], rest, next);
  if (child === undefined || (isTable(child) && Object.keys(child).length === 0)) {
    Reflect.deleteProperty(table, key);
  } else {
    table[key] = child;
  }
  return table;
}

/** `doc` with `value` at `path` (see {@link setIn}). */
export function withValue(doc: Doc, path: readonly string[], value: unknown): Doc {
  const next = setIn(doc, path, value);
  return isTable(next) ? next : {};
}
