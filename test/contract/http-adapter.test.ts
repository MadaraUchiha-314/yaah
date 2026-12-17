/**
 * The Workers build's HTTP adapter answers every A2A call exactly as the SDK's Express
 * handlers do: the same status, content type and body, streams included. Each scenario
 * runs once against the Express app (mounted as the server build mounts it) and once
 * against the adapter, each on a fresh request handler, and the two transcripts must match.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Message, Task } from '@a2a-js/sdk';
import { Role, TaskState } from '@a2a-js/sdk';
import type { AgentExecutor, ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server';
import {
  AgentEvent,
  DefaultRequestHandler,
  InMemoryTaskStore,
  UnauthenticatedUser,
} from '@a2a-js/sdk/server';
import { UserBuilder, jsonRpcHandler, restHandler } from '@a2a-js/sdk/server/express';
import express from 'express';

import { JSONRPC_PATH, REST_PATH, buildAgentCard } from '../../src/app/api-server/agent-card.ts';
import { a2aFetchHandler } from '../../src/workers/http-adapter.ts';

/**
 * Echoes the user's text. `hold` leaves the task waiting for input until it is canceled;
 * `echo` answers with a message instead of a task.
 */
class EchoExecutor implements AgentExecutor {
  readonly #held = new Map<string, () => void>();

  async execute(request: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId, userMessage } = request;
    const part = userMessage.parts[0]?.content;
    const text = part?.$case === 'text' ? part.value : '';
    const reply: Message = {
      messageId: `reply-${userMessage.messageId}`,
      contextId,
      taskId: '',
      role: Role.ROLE_AGENT,
      parts: [
        {
          content: { $case: 'text', value: `echo: ${text}` },
          metadata: undefined,
          filename: '',
          mediaType: 'text/plain',
        },
      ],
      metadata: undefined,
      extensions: [],
      referenceTaskIds: [],
    };
    if (text === 'echo') {
      bus.publish(AgentEvent.message(reply));
      bus.finished();
      return;
    }
    const status = (state: TaskState): Task['status'] => ({
      state,
      message: undefined,
      timestamp: new Date().toISOString(),
    });
    bus.publish(
      AgentEvent.task({
        id: taskId,
        contextId,
        status: status(TaskState.TASK_STATE_SUBMITTED),
        artifacts: [],
        history: [userMessage],
        metadata: undefined,
      }),
    );
    const update = (state: TaskState): void => {
      bus.publish(
        AgentEvent.statusUpdate({ taskId, contextId, status: status(state), metadata: undefined }),
      );
    };
    if (text === 'hold') {
      const canceled = new Promise<void>((resolve: () => void) => {
        this.#held.set(taskId, resolve);
      });
      update(TaskState.TASK_STATE_INPUT_REQUIRED);
      await canceled;
      update(TaskState.TASK_STATE_CANCELED);
      bus.finished();
      return;
    }
    update(TaskState.TASK_STATE_WORKING);
    bus.publish(
      AgentEvent.artifactUpdate({
        taskId,
        contextId,
        artifact: {
          artifactId: 'reply',
          name: '',
          description: '',
          parts: reply.parts,
          metadata: undefined,
          extensions: [],
        },
        append: false,
        lastChunk: true,
        metadata: undefined,
      }),
    );
    update(TaskState.TASK_STATE_COMPLETED);
    bus.finished();
  }

  cancelTask(taskId: string): Promise<void> {
    this.#held.get(taskId)?.();
    return Promise.resolve();
  }
}

function requestHandler(): DefaultRequestHandler {
  const card = buildAgentCard({
    name: 'echo',
    description: 'echoes',
    version: '0.0.0',
    baseUrl: 'http://yaah.test',
    commands: [],
    durable: { mode: 'none', dashboardUrl: null },
  });
  return new DefaultRequestHandler(card, new InMemoryTaskStore(), new EchoExecutor());
}

/** Makes one HTTP call: a path under the harness's base URL and the `fetch` options. */
type Call = (path: string, init?: RequestInit) => Promise<Response>;

/** What a response looked like, with the server's ids and clocks made comparable. */
interface Seen {
  readonly status: number;
  readonly contentType: string | null;
  readonly body: string;
}

const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gu;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/gu;

/** Records what `response` said. Ids become `<id1>`, `<id2>`… in order of appearance. */
async function seen(response: Response, ids: Map<string, string>): Promise<Seen> {
  const body = (await response.text())
    .replaceAll(TIMESTAMP, '<time>')
    .replaceAll(UUID, (id: string) => {
      const known = ids.get(id) ?? `<id${String(ids.size + 1)}>`;
      ids.set(id, known);
      return known;
    });
  return { status: response.status, contentType: response.headers.get('content-type'), body };
}

const servers: { close(): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** The SDK's Express handlers, mounted on the server build's paths, on an ephemeral port. */
async function viaExpress(): Promise<Call> {
  const app = express();
  const options = { requestHandler: requestHandler(), userBuilder: UserBuilder.noAuthentication };
  app.use(REST_PATH, restHandler(options));
  app.use(JSONRPC_PATH, jsonRpcHandler(options));
  const server = await new Promise<ReturnType<typeof app.listen>>(
    (resolve: (s: ReturnType<typeof app.listen>) => void) => {
      const listening = app.listen(0, '127.0.0.1', () => {
        resolve(listening);
      });
    },
  );
  servers.push({
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${String(port)}${path}`, init);
}

/** The adapter, called in process with a Fetch `Request`. */
function viaAdapter(): Call {
  const handle = a2aFetchHandler({
    requestHandler: requestHandler(),
    userBuilder: () => Promise.resolve(new UnauthenticatedUser()),
  });
  return (path: string, init?: RequestInit) => handle(new Request(`http://yaah.test${path}`, init));
}

/** A scenario: calls made in order, returning what each answered. */
type Scenario = (call: Call, seen: (response: Response) => Promise<Seen>) => Promise<Seen[]>;

/** Runs `scenario` against Express and the adapter, and returns both transcripts. */
async function both(scenario: Scenario): Promise<[Seen[], Seen[]]> {
  const transcript = (call: Call): Promise<Seen[]> => {
    const ids = new Map<string, string>();
    return scenario(call, (response: Response) => seen(response, ids));
  };
  return [await transcript(await viaExpress()), await transcript(viaAdapter())];
}

const JSON_HEADERS = { 'content-type': 'application/json', 'a2a-version': '1.0' };

function message(text: string, extra: object = {}): object {
  return { messageId: `m-${text}`, role: 'ROLE_USER', parts: [{ text }], ...extra };
}

function rpc(method: string, params: unknown, id: unknown = 1): RequestInit {
  return {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  };
}

function post(body: unknown, headers: Record<string, string> = JSON_HEADERS): RequestInit {
  return { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) };
}

const GET: RequestInit = { headers: { 'a2a-version': '1.0' } };

/** The id of the task a JSON-RPC or REST answer carries. */
async function taskIdOf(response: Response): Promise<string> {
  const text = await response.clone().text();
  return /"task":\{"id":"(?<id>[^"]+)"/u.exec(text)?.groups?.['id'] ?? '';
}

describe('the HTTP adapter answers as the SDK Express handlers do', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: JSON-RPC calls get the Express handler's answers
   *   Given the SDK's Express JSON-RPC handler and the adapter, each on an echo agent
   *   When each is sent SendMessage (a task, and a message), GetTask and CancelTask
   *   Then both answer with the same status, content type and body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('JSON-RPC send, get and cancel', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const sent = await call(JSONRPC_PATH, rpc('SendMessage', { message: message('hi') }));
      const id = await taskIdOf(sent);
      return [
        await look(sent),
        await look(
          await call(JSONRPC_PATH, rpc('SendMessage', { message: message('echo') }, 'two')),
        ),
        await look(await call(JSONRPC_PATH, rpc('GetTask', { id, historyLength: 1 }))),
        await look(await call(JSONRPC_PATH, rpc('CancelTask', { id }))),
      ];
    });
    expect(actual).toEqual(expected);
    expect(expected[0]?.body).toContain('TASK_STATE_COMPLETED');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a JSON-RPC stream is framed as the Express handler frames it
   *   Given the SDK's Express JSON-RPC handler and the adapter, each on an echo agent
   *   When each is sent SendStreamingMessage
   *   Then both answer 200 text/event-stream with the same events
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('JSON-RPC message stream', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(await call(JSONRPC_PATH, rpc('SendStreamingMessage', { message: message('hi') }))),
    ]);
    expect(actual).toEqual(expected);
    expect(expected[0]?.contentType).toBe('text/event-stream');
    expect(expected[0]?.body.startsWith('data: {"jsonrpc":"2.0"')).toBe(true);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a JSON-RPC subscription follows a task until it is canceled
   *   Given a task waiting for input, on the Express handler and on the adapter
   *   When each is sent SubscribeToTask and then CancelTask
   *   Then both stream the same events and answer the cancel alike
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('JSON-RPC resubscribe and cancel', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const sent = await call(JSONRPC_PATH, rpc('SendMessage', { message: message('hold') }));
      const id = await taskIdOf(sent);
      const stream = await call(JSONRPC_PATH, rpc('SubscribeToTask', { id }));
      const canceled = await call(JSONRPC_PATH, rpc('CancelTask', { id }));
      return [await look(sent), await look(stream), await look(canceled)];
    });
    expect(actual).toEqual(expected);
    expect(expected[1]?.body).toContain('TASK_STATE_CANCELED');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: JSON-RPC errors have the Express handler's shape
   *   Given the SDK's Express JSON-RPC handler and the adapter
   *   When each is sent bad JSON, an unknown method, an unknown task, a subscription to
   *     an unknown task, the wrong content type, no protocol version and no body
   *   Then both answer with the same status, content type and error body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('JSON-RPC error shapes', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(await call(JSONRPC_PATH, post('{"jsonrpc":'))),
      await look(await call(JSONRPC_PATH, post('"a string"'))),
      await look(await call(JSONRPC_PATH, rpc('message/send', { message: message('hi') }))),
      await look(await call(JSONRPC_PATH, rpc('GetTask', { id: 'no-such-task' }))),
      await look(await call(JSONRPC_PATH, rpc('SubscribeToTask', { id: 'no-such-task' }))),
      await look(await call(JSONRPC_PATH, rpc('GetTask', 'not an object'))),
      await look(await call(JSONRPC_PATH, post({ id: 3 }, { 'content-type': 'text/plain' }))),
      await look(
        await call(
          JSONRPC_PATH,
          post(
            { jsonrpc: '2.0', id: 4, method: 'GetTask', params: { id: 'x' } },
            { 'content-type': 'application/json' },
          ),
        ),
      ),
      await look(await call(JSONRPC_PATH, { method: 'POST', headers: { 'a2a-version': '1.0' } })),
      await look(await call(JSONRPC_PATH, post('', JSON_HEADERS))),
    ]);
    expect(actual).toEqual(expected);
    expect(expected[0]?.body).toContain('-32700');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: REST calls get the Express handler's answers
   *   Given the SDK's Express REST handler and the adapter, each on an echo agent
   *   When each is sent message:send (a task, and a message), a task get, a task list
   *     and a cancel of a finished task
   *   Then both answer with the same status, content type and body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST send, get, list and cancel', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const sent = await call(`${REST_PATH}/message:send`, post({ message: message('hi') }));
      const id = await taskIdOf(sent);
      return [
        await look(sent),
        await look(await call(`${REST_PATH}/message:send`, post({ message: message('echo') }))),
        await look(await call(`${REST_PATH}/tasks/${id}?historyLength=1`, GET)),
        await look(await call(`${REST_PATH}/tasks?includeArtifacts=true`, GET)),
        await look(await call(`${REST_PATH}/tasks/${id}:cancel`, post({}))),
      ];
    });
    expect(actual).toEqual(expected);
    expect(expected[0]?.contentType).toBe('application/a2a+json; charset=utf-8');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a REST stream is framed as the Express handler frames it
   *   Given the SDK's Express REST handler and the adapter, each on an echo agent
   *   When each is sent message:stream
   *   Then both answer 200 text/event-stream with the same events
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST message stream', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(await call(`${REST_PATH}/message:stream`, post({ message: message('hi') }))),
    ]);
    expect(actual).toEqual(expected);
    expect(expected[0]?.contentType).toBe('text/event-stream');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a REST subscription follows a task until it is canceled
   *   Given a task waiting for input, on the Express handler and on the adapter
   *   When each is sent tasks/{id}:subscribe and then tasks/{id}:cancel
   *   Then both stream the same events and answer the cancel alike
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST resubscribe and cancel', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const sent = await call(`${REST_PATH}/message:send`, post({ message: message('hold') }));
      const id = await taskIdOf(sent);
      const stream = await call(`${REST_PATH}/tasks/${id}:subscribe`, GET);
      const canceled = await call(`${REST_PATH}/tasks/${id}:cancel`, post({}));
      return [await look(sent), await look(stream), await look(canceled)];
    });
    expect(actual).toEqual(expected);
    expect(expected[1]?.body).toContain('TASK_STATE_CANCELED');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: REST errors have the Express handler's shape
   *   Given the SDK's Express REST handler and the adapter
   *   When each is sent bad JSON, the wrong content type, a message without an id, an
   *     unknown task, a subscription to an unknown task, a bad history length and no
   *     protocol version
   *   Then both answer with the same status, content type and error body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST error shapes', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(await call(`${REST_PATH}/message:send`, post('{"message":'))),
      await look(
        await call(
          `${REST_PATH}/message:send`,
          post({}, { 'content-type': 'text/plain', 'a2a-version': '1.0' }),
        ),
      ),
      await look(await call(`${REST_PATH}/message:send`, post({ message: { role: 'ROLE_USER' } }))),
      await look(await call(`${REST_PATH}/message:stream`, post({}))),
      await look(await call(`${REST_PATH}/tasks/no-such-task`, GET)),
      await look(await call(`${REST_PATH}/tasks/no-such-task:cancel`, post({}))),
      await look(await call(`${REST_PATH}/tasks/no-such-task:subscribe`, GET)),
      await look(await call(`${REST_PATH}/tasks/no-such-task?historyLength=x`, GET)),
      await look(await call(`${REST_PATH}/tenant-a/tasks/no-such-task`, GET)),
      await look(await call(`${REST_PATH}/tasks?pageSize=0`, GET)),
      await look(await call(`${REST_PATH}/tasks/no-such-task`)),
    ]);
    expect(actual).toEqual(expected);
    expect(expected[4]?.status).toBe(404);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a path neither binding serves is not found
   *   Given the SDK's Express handlers and the adapter
   *   When each is asked for a REST path that does not exist, or GET on the JSON-RPC path
   *   Then both answer 404
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('unknown paths', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(await call(`${REST_PATH}/nothing-here`, GET)),
      await look(await call(JSONRPC_PATH, GET)),
    ]);
    // Express answers with its own HTML page; only the status is the contract.
    expect(actual.map((s: Seen) => s.status)).toEqual(expected.map((s: Seen) => s.status));
    expect(actual.map((s: Seen) => s.status)).toEqual([404, 404]);
  });
});
