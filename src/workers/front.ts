/**
 * The front of the workers build: the server build's guard chain (`guards.ts` of the
 * api-server) over the Fetch API, then the forward to the caller's session object. It
 * holds no state, and every check runs before any object is called:
 *
 * 1. the origin rule, with `YAAH_ALLOWED_ORIGINS`;
 * 2. the access token, when `YAAH_ACCESS_TOKEN` is set;
 * 3. the client address, from `CF-Connecting-IP` only (`X-Forwarded-For` is ignored);
 * 4. the settings headers (the browser key is required on `/a2a*`) and their caps;
 * 5. the body and part limits.
 *
 * Then the admission object of the client address admits the request, or the request is
 * refused: with its 429, or with 503 when it cannot be reached. Every refusal is plain
 * JSON, `{ code, message }`, with no stack and no header value but the refused origin.
 */
import {
  CORS_HEADERS,
  messageOf,
  opensTask,
  originAllowed,
  partRefusal,
} from '../app/api-server/guards.ts';
import { defaultConfig, parseConfig } from '../kernel/config.ts';
import type { YaahConfig } from '../kernel/config-types.ts';
import { t } from '../kernel/strings.ts';
import type { Admitted } from './admission.ts';
import { admissionName } from './admission.ts';
import type { SettingsHeaders } from './headers.ts';
import {
  BROWSER_HEADER,
  CONFIG_HEADER,
  CREDENTIALS_HEADER,
  HeaderError,
  objectName,
  readSettingsHeaders,
} from './headers.ts';
import type { OperatorLimits } from './settings-rules.ts';
import { withOperatorLimits } from './settings-rules.ts';
import type { Env } from './worker.ts';

export const CARD_PATH = '/.well-known/agent-card.json';

/** The model-provider entries, each disabled in the card of the checked-in defaults. */
const MODEL_ENTRIES = [
  'llm-openai',
  'llm-anthropic',
  'llm-openai-compatible',
  'system-one-openai',
  'speech-openai-stt',
  'speech-openai-tts',
  'tool-image-openai',
];
/** The checked-in defaults with every model-provider entry disabled. */
export const DEFAULT_CARD_CONFIG = MODEL_ENTRIES.map(
  (id: string) => `[[overrides]]\nid = "${id}"\ndisabled = true\n`,
).join('');

/** What a cross-origin page may send: the A2A headers, the settings headers and the token. */
const ALLOWED_HEADERS = `${CORS_HEADERS}, Authorization, X-Yaah-Browser, X-Yaah-Config, X-Yaah-Credentials`;

/** The name of the object that serves the card of a caller without settings. */
const cardObject = (store: string): string => `${store}:card`;

/**
 * An operator limit from a Worker variable. One that is not a positive number keeps the
 * checked-in default: a mistyped variable must not lift the limit.
 */
function operatorLimit(value: string | undefined, fallback: number): number {
  const limit = Number(value);
  return Number.isFinite(limit) && limit > 0 ? limit : fallback;
}

/** The operator's abuse limits, from the Worker's variables. */
export function operatorLimits(env: Env): OperatorLimits {
  const { limits } = defaultConfig();
  return {
    maxOpenTasksPerCaller: operatorLimit(
      env.YAAH_MAX_OPEN_TASKS_PER_CALLER,
      limits.maxOpenTasksPerCaller,
    ),
    maxRequestsPerMinute: operatorLimit(
      env.YAAH_MAX_REQUESTS_PER_MINUTE,
      limits.maxRequestsPerMinute,
    ),
  };
}

function refuse(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status });
}

/** The origins allowed besides the Worker's own: `YAAH_ALLOWED_ORIGINS`, comma-separated. */
function allowedOrigins(env: Env): string[] {
  return (env.YAAH_ALLOWED_ORIGINS ?? '').split(',').flatMap((origin: string) => {
    const trimmed = origin.trim();
    return trimmed === '' ? [] : [trimmed];
  });
}

function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
}

/** Whether `authorization` carries `token`, compared in constant time over the digests. */
async function tokenMatches(authorization: string | null, token: string): Promise<boolean> {
  const given = /^Bearer (?<token>.+)$/u.exec(authorization ?? '')?.groups?.['token'] ?? '';
  const [a, b] = await Promise.all([sha256(given), sha256(token)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/**
 * The limits that apply: the checked-in body and part limits, and the per-caller limits
 * as `min(operator, user)`. A configuration the schema refuses counts as the defaults
 * here; the session object then refuses it, naming the key.
 */
function limitsFor(configText: string | undefined, env: Env): YaahConfig['limits'] {
  const defaults = defaultConfig();
  let config = defaults;
  try {
    config = parseConfig(configText ?? '', 'config.toml');
  } catch {
    // Refused by the session object, which names the key.
  }
  const { limits } = withOperatorLimits(config, operatorLimits(env));
  return {
    ...defaults.limits,
    maxOpenTasksPerCaller: limits.maxOpenTasksPerCaller,
    maxRequestsPerMinute: limits.maxRequestsPerMinute,
  };
}

/** The settings headers, or null on a card request that carries none. */
function settingsOf(request: Request, path: string): SettingsHeaders | null {
  const headers = [BROWSER_HEADER, CONFIG_HEADER, CREDENTIALS_HEADER];
  if (path === CARD_PATH && !headers.some((header: string) => request.headers.has(header))) {
    return null;
  }
  return readSettingsHeaders(request.headers);
}

/** A request's body and the message it sends, or the refusal of the body and part limits. */
async function readBody(
  request: Request,
  limits: YaahConfig['limits'],
): Promise<
  Response | { body: ArrayBuffer | null; message: Readonly<Record<string, unknown>> | null }
> {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return { body: null, message: null };
  }
  const overBody = (): Response =>
    refuse(413, 'server.limit.body', t('server.limit.body', { limit: limits.maxBodyBytes }));
  if (Number(request.headers.get('content-length') ?? 0) > limits.maxBodyBytes) {
    return overBody();
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > limits.maxBodyBytes) {
    return overBody();
  }
  let message: Readonly<Record<string, unknown>> | null = null;
  try {
    message = messageOf(JSON.parse(new TextDecoder().decode(body)));
  } catch {
    // Not JSON: the session object's A2A layer answers with its parse error.
  }
  const refusal = message === null ? null : partRefusal(message, limits);
  return refusal === null ? { body, message } : refuse(413, refusal.code, refusal.message);
}

/** Checks, admits and forwards an API request. */
async function serve(request: Request, env: Env, url: URL): Promise<Response> {
  const token = env.YAAH_ACCESS_TOKEN ?? '';
  if (token !== '' && !(await tokenMatches(request.headers.get('authorization'), token))) {
    const refused = refuse(401, 'auth.token', t('error.auth.token'));
    refused.headers.set('WWW-Authenticate', 'Bearer');
    return refused;
  }
  const address = request.headers.get('cf-connecting-ip') ?? '';
  if (address === '') {
    return refuse(400, 'request.no-client-address', t('error.request.no-client-address'));
  }
  let settings: SettingsHeaders | null;
  try {
    settings = settingsOf(request, url.pathname);
  } catch (error) {
    if (error instanceof HeaderError) {
      return refuse(error.status, error.code, error.message);
    }
    throw error;
  }
  const limits = limitsFor(settings?.configText, env);
  const read = await readBody(request, limits);
  if (read instanceof Response) {
    return read;
  }
  const { body, message } = read;
  let admitted: Admitted;
  try {
    const admission = env.ADMISSION.get(
      env.ADMISSION.idFromName(admissionName(env.YAAH_STORE, address)),
    );
    admitted = await admission.admit({
      createsTask: message !== null && opensTask(message),
      limits: {
        maxRequestsPerMinute: limits.maxRequestsPerMinute,
        maxOpenTasksPerCaller: limits.maxOpenTasksPerCaller,
      },
    });
  } catch {
    // Fail closed: no count, no admission.
    return refuse(503, 'admission.unavailable', t('error.admission.unavailable'));
  }
  if (!admitted.ok) {
    return refuse(admitted.status, admitted.code, admitted.message);
  }
  if (settings === null) {
    const session = env.SESSIONS.get(env.SESSIONS.idFromName(cardObject(env.YAAH_STORE)));
    return Response.json(await session.defaultCard(url.origin));
  }
  const headers = new Headers(request.headers);
  // The token is the front's alone; the harness never sees it.
  headers.delete('authorization');
  const name = await objectName(env.YAAH_STORE, settings.browserKey);
  const session = env.SESSIONS.get(env.SESSIONS.idFromName(name));
  return session.fetch(url.href, { method: request.method, headers, body });
}

/** The answer to an API request (`/a2a*` and the agent card). */
export async function front(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin !== null && !originAllowed(origin, url.origin, allowedOrigins(env))) {
    return refuse(403, 'server.origin-rejected', t('server.origin-rejected', { origin }));
  }
  const crossOrigin = origin !== null && origin !== url.origin;
  let response: Response;
  if (crossOrigin && request.method === 'OPTIONS') {
    response = new Response(null, { status: 204 });
  } else {
    try {
      response = await serve(request, env, url);
    } catch {
      response = refuse(500, 'internal', t('error.internal'));
    }
  }
  if (!crossOrigin) {
    return response;
  }
  // As the server build's origin guard: an allowed page may read the answer.
  const shared = new Response(response.body, response);
  shared.headers.set('Access-Control-Allow-Origin', origin);
  shared.headers.set('Vary', 'Origin');
  shared.headers.set('Access-Control-Allow-Headers', ALLOWED_HEADERS);
  shared.headers.set('Access-Control-Expose-Headers', 'A2A-Extensions');
  return shared;
}
