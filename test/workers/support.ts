/**
 * What the session-object scenarios share: settings headers, a scripted model provider on
 * an https test origin, JSON-RPC calls and captured console lines.
 *
 * The session object runs in the tests' own isolate, so replacing `globalThis.fetch` and
 * `console.log` here reaches it: the guarded fetch calls the global `fetch` late.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach } from 'vitest';

import { encodeHeader } from '../../src/workers/headers.ts';
import type { Env } from '../../src/workers/worker.ts';
import worker from '../../src/workers/worker.ts';

/** The fake key of the testing plan. Not a secret: the abuse-1 test greps for it. */
export const KEY = 'sk-test-issue14';
/** The Worker's public origin in these tests. */
export const ORIGIN = 'https://yaah.example';
/** The scripted model provider. */
export const LLM_ORIGIN = 'https://llm.test';
export const ADDRESS = '203.0.113.7';

/** A configuration whose model is served by the scripted provider, its key named `SCRIPTED_KEY`. */
export const SCRIPTED_CONFIG = `
[model]
llm = "scripted/m"

[[providers.compatible]]
id = "scripted"
base_url = "${LLM_ORIGIN}/v1"
api_key_env = "SCRIPTED_KEY"
models = ["m"]
`;

/** A fresh browser key: 256 random bits, base64url. */
export function browserKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/** One browser: its key and the settings it sends. */
export interface Browser {
  readonly key: string;
  readonly config?: string;
  readonly credentials?: Readonly<Record<string, string>>;
}

/** A browser on the scripted provider, with the fake key. */
export function scriptedBrowser(extra: Partial<Browser> = {}): Browser {
  return {
    key: browserKey(),
    config: SCRIPTED_CONFIG,
    credentials: { SCRIPTED_KEY: KEY },
    ...extra,
  };
}

/** The headers a request of `browser` carries once the front has forwarded it. */
export function headersOf(browser: Browser): Record<string, string> {
  return {
    'x-yaah-browser': browser.key,
    'cf-connecting-ip': ADDRESS,
    ...(browser.config === undefined ? {} : { 'x-yaah-config': encodeHeader(browser.config) }),
    ...(browser.credentials === undefined
      ? {}
      : { 'x-yaah-credentials': encodeHeader(JSON.stringify(browser.credentials)) }),
  };
}

/** The session object of `browser`, as the front names it (one per key). */
export function sessionOf(browser: Browser): DurableObjectStub {
  return env.SESSIONS.get(env.SESSIONS.idFromName(browser.key));
}

let rpcId = 0;

/** Sends a JSON-RPC call to `browser`'s session object. */
export function rpc(
  browser: Browser,
  method: string,
  params: unknown,
  stub: DurableObjectStub = sessionOf(browser),
): Promise<Response> {
  rpcId += 1;
  return stub.fetch(`${ORIGIN}/a2a`, {
    method: 'POST',
    headers: { ...headersOf(browser), 'content-type': 'application/json', 'a2a-version': '1.0' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  });
}

/** A user message, optionally on an existing task. */
export function message(text: string, taskId?: string): object {
  return {
    messageId: crypto.randomUUID(),
    role: 'ROLE_USER',
    parts: [{ text }],
    ...(taskId === undefined ? {} : { taskId }),
  };
}

/** The JSON-RPC result of a call, failing loudly on an error. */
export async function resultOf(response: Response): Promise<Record<string, unknown>> {
  const body: { result?: Record<string, unknown>; error?: unknown } = await response.json();
  if (body.result === undefined) {
    throw new Error(`no result: ${JSON.stringify(body)}`);
  }
  return body.result;
}

/** A task, as the JSON-RPC answers carry it. */
export interface TaskView {
  readonly id: string;
  readonly status: { readonly state: string; readonly message?: unknown };
  readonly history?: readonly unknown[];
  readonly artifacts?: readonly unknown[];
}

/** The task id in a JSON-RPC answer's text: the first task it holds. */
export function taskIdIn(text: string): string {
  return /"id":"(?<id>[^"]+)","contextId"/u.exec(text)?.groups?.['id'] ?? '';
}

/** The id of the task a SendMessage result holds. */
export function sentTaskId(result: Record<string, unknown>): string {
  return taskIdIn(JSON.stringify(result));
}

/** Waits `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve: () => void) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Waits until `ready()` holds, polling from the test's own context: a promise the session
 * object settled would run what follows in the object's context, whose I/O the test may not
 * touch.
 */
export async function until(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 1000 && !ready(); attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    await sleep(5);
  }
}

/**
 * Sends a request to the Worker entry, as the network would, with `vars` over its env.
 * The scenarios that are not about the flood lift the per-minute limit, since they poll.
 */
export function viaWorker(
  path: string,
  init: RequestInit = {},
  vars: Partial<Env> = {},
): Promise<Response> {
  const request = new Request(`${ORIGIN}${path}`, init);
  const fetch = worker.fetch;
  if (fetch === undefined) {
    throw new Error('the Worker has no fetch handler');
  }
  return Promise.resolve(
    fetch(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test request has no cf properties
      request as Parameters<typeof fetch>[0],
      { ...env, YAAH_MAX_REQUESTS_PER_MINUTE: '100000', ...vars },
      createExecutionContext(),
    ),
  );
}

/** A JSON-RPC call of `browser` through the Worker entry. */
export function frontRpc(
  browser: Browser,
  method: string,
  params: unknown,
  vars: Partial<Env> = {},
): Promise<Response> {
  rpcId += 1;
  return viaWorker(
    '/a2a',
    {
      method: 'POST',
      headers: { ...headersOf(browser), 'content-type': 'application/json', 'a2a-version': '1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
    },
    vars,
  );
}

/** Reads the task through GetTask. */
export async function getTask(browser: Browser, id: string): Promise<TaskView> {
  const result = await resultOf(await rpc(browser, 'GetTask', { id }));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the A2A task shape
  return result as unknown as TaskView;
}

/** Polls the task until `done` holds of it. */
export async function waitForTask(
  browser: Browser,
  id: string,
  done: (task: TaskView) => boolean,
): Promise<TaskView> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    const task = await getTask(browser, id);
    if (done(task)) {
      return task;
    }
    // oxlint-disable-next-line no-await-in-loop -- polling
    await sleep(25);
  }
  throw new Error(`task ${id} did not settle`);
}

/** Chat Completions chunks for `text`, as server-sent events ending with `[DONE]`. */
export function chatReply(text: string): string {
  const chunk = (delta: object, finish: string | null): string =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return `${chunk({ role: 'assistant', content: text }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`;
}

/** One call the harness made to the network. */
export interface OutboundCall {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: string;
}

/** What the scripted provider answers a call with. */
export type Script = (call: OutboundCall) => Response | Promise<Response>;

/** The scripted provider: every outbound call, and what it answers. */
export const outbound: { calls: OutboundCall[]; script: Script } = {
  calls: [],
  script: () => sse(chatReply('Hello from the scripted model.')),
};

/** A streaming 200 with `body` as server-sent events. */
export function sse(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Console lines written while a test ran. */
export const consoleLines: string[] = [];

const realFetch = globalThis.fetch;
const realLog = console.log;

beforeEach(() => {
  outbound.calls = [];
  outbound.script = () => sse(chatReply('Hello from the scripted model.'));
  consoleLines.length = 0;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const call = {
      url: request.url,
      authorization: request.headers.get('authorization'),
      body: request.body === null ? '' : await request.text(),
    };
    outbound.calls.push(call);
    return outbound.script(call);
  };
  console.log = (...items: unknown[]): void => {
    consoleLines.push(items.map(String).join(' '));
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});
