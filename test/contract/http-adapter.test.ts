/**
 * The Workers build's HTTP adapter answers every A2A call exactly as the SDK's Express
 * handlers do: the same status, content type and body, streams included. Each scenario
 * runs once against the Express app (mounted as the server build mounts it) and once
 * against the adapter, each on a fresh request handler, and the two transcripts must match.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { AgentCard, Message, Task } from '@a2a-js/sdk';
import { Role, TaskState } from '@a2a-js/sdk';
import type {
  AgentExecutor,
  ExecutionEventBus,
  RequestContext,
  ServerCallContext,
} from '@a2a-js/sdk/server';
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
 * `echo` answers with a message instead of a task; `ext` activates an extension.
 */
class EchoExecutor implements AgentExecutor {
  readonly #held = new Map<string, () => void>();

  async execute(request: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId, userMessage } = request;
    const part = userMessage.parts[0]?.content;
    const text = part?.$case === 'text' ? part.value : '';
    if (text === 'ext') {
      request.context?.addActivatedExtension('urn:yaah:test');
    }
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

/** Fails to save the task `boom` once it is working, so its stream breaks after the first event. */
class FailingStore extends InMemoryTaskStore {
  override async save(task: Task, context: ServerCallContext): Promise<void> {
    const part = task.history[0]?.parts[0]?.content;
    if (
      part?.$case === 'text' &&
      part.value === 'boom' &&
      task.status?.state === TaskState.TASK_STATE_WORKING
    ) {
      throw new Error('store is down');
    }
    await super.save(task, context);
  }
}

/** What the agent card says it supports, and the extended card when it offers one. */
interface Offers {
  readonly pushNotifications?: boolean;
  readonly extendedCard?: AgentCard;
}

function requestHandler(offers: Offers = {}): DefaultRequestHandler {
  const card = buildAgentCard({
    name: 'echo',
    description: 'echoes',
    version: '0.0.0',
    baseUrl: 'http://yaah.test',
    commands: [],
    durable: { mode: 'none', dashboardUrl: null },
  });
  if (card.capabilities !== undefined) {
    card.capabilities.pushNotifications = offers.pushNotifications ?? true;
    card.capabilities.extendedAgentCard = offers.extendedCard !== undefined;
  }
  return new DefaultRequestHandler(
    card,
    new FailingStore(),
    new EchoExecutor(),
    undefined,
    undefined,
    undefined,
    offers.extendedCard,
  );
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
async function viaExpress(offers?: Offers): Promise<Call> {
  const app = express();
  const options = {
    requestHandler: requestHandler(offers),
    userBuilder: UserBuilder.noAuthentication,
  };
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
function viaAdapter(offers?: Offers): Call {
  const handle = a2aFetchHandler({
    requestHandler: requestHandler(offers),
    userBuilder: () => Promise.resolve(new UnauthenticatedUser()),
  });
  return (path: string, init?: RequestInit) => handle(new Request(`http://yaah.test${path}`, init));
}

/** A scenario: calls made in order, returning what each answered. */
type Scenario = (call: Call, seen: (response: Response) => Promise<Seen>) => Promise<Seen[]>;

/** Runs `scenario` against Express and the adapter, and returns both transcripts. */
async function both(scenario: Scenario, offers?: Offers): Promise<[Seen[], Seen[]]> {
  const transcript = (call: Call): Promise<Seen[]> => {
    const ids = new Map<string, string>();
    return scenario(call, (response: Response) => seen(response, ids));
  };
  return [await transcript(await viaExpress(offers)), await transcript(viaAdapter(offers))];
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
   * Scenario: REST push-notification configs get the Express handler's answers
   *   Given an agent card that offers push notifications, on Express and on the adapter
   *   When each is asked to create, list, get and delete a task's push config, for a
   *     known task, an unknown task and an unknown config
   *   Then both answer with the same status, content type and body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST push-notification configs', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const sent = await call(`${REST_PATH}/message:send`, post({ message: message('hi') }));
      const id = await taskIdOf(sent);
      const configs = `${REST_PATH}/tasks/${id}/pushNotificationConfigs`;
      const remove: RequestInit = { method: 'DELETE', headers: { 'a2a-version': '1.0' } };
      return [
        await look(sent),
        await look(await call(configs, post({ id: 'c1', url: 'https://hook.test/a', token: 't' }))),
        await look(await call(configs, GET)),
        await look(await call(`${configs}/c1`, GET)),
        await look(await call(`${configs}/c2`, GET)),
        await look(await call(`${configs}/c1`, remove)),
        await look(await call(configs, GET)),
        await look(
          await call(
            `${REST_PATH}/tasks/no-such-task/pushNotificationConfigs`,
            post({ id: 'c1', url: 'https://hook.test/a' }),
          ),
        ),
        await look(await call(`${REST_PATH}/tasks/no-such-task/pushNotificationConfigs`, GET)),
      ];
    });
    expect(actual).toEqual(expected);
    expect(expected.map((s: Seen) => s.status).slice(1, 6)).toEqual([201, 200, 200, 404, 204]);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: push configs are refused when the card does not offer them
   *   Given an agent card without push notifications, on Express and on the adapter
   *   When each is asked to create, list, get and delete a push config
   *   Then both refuse alike
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST push-notification configs, not offered', async () => {
    const [expected, actual] = await both(
      async (call, look) => {
        const sent = await call(`${REST_PATH}/message:send`, post({ message: message('hi') }));
        const id = await taskIdOf(sent);
        const configs = `${REST_PATH}/tasks/${id}/pushNotificationConfigs`;
        return [
          await look(await call(configs, post({ id: 'c1', url: 'https://hook.test/a' }))),
          await look(await call(configs, GET)),
          await look(await call(`${configs}/c1`, GET)),
          await look(
            await call(`${configs}/c1`, { method: 'DELETE', headers: { 'a2a-version': '1.0' } }),
          ),
        ];
      },
      { pushNotifications: false },
    );
    expect(actual).toEqual(expected);
    expect(expected[0]?.body).toContain('PUSH_NOTIFICATION_NOT_SUPPORTED');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: the extended agent card is served as Express serves it
   *   Given one agent card that offers an extended card and one that does not
   *   When each binding is asked for the extended agent card
   *   Then both answer with the same status, content type and body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST extended agent card', async () => {
    const extendedCard = {
      ...buildAgentCard({
        name: 'echo extended',
        description: 'echoes more',
        version: '0.0.0',
        baseUrl: 'http://yaah.test',
        commands: [],
        durable: { mode: 'none', dashboardUrl: null },
      }),
    };
    const ask = async (
      call: Call,
      look: (response: Response) => Promise<Seen>,
    ): Promise<Seen[]> => [await look(await call(`${REST_PATH}/extendedAgentCard`, GET))];
    const [offered, offeredAdapter] = await both(ask, { extendedCard });
    const [refused, refusedAdapter] = await both(ask);
    expect(offeredAdapter).toEqual(offered);
    expect(refusedAdapter).toEqual(refused);
    expect(offered[0]?.status).toBe(200);
    expect(refused[0]?.status).not.toBe(200);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: REST query, tenant, body and stream edge cases match Express
   *   Given the SDK's Express REST handler and the adapter
   *   When each is sent task lists filtered by status and page size, bad page sizes, a
   *     negative history length, a tenant-prefixed send, a send with no body, a stream
   *     that activates an extension and a stream that breaks after its first event
   *   Then both answer with the same status, content type and body
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('REST edge cases', async () => {
    const [expected, actual] = await both(async (call, look) => {
      const held = await call(`${REST_PATH}/message:send`, post({ message: message('hold') }));
      const id = await taskIdOf(held);
      const subscribed = await call(`${REST_PATH}/tasks/${id}:subscribe`, GET);
      const opened = subscribed.status;
      // The client goes away mid-stream: the adapter ends its source.
      await subscribed.body?.cancel();
      return [
        await look(held),
        { status: opened, contentType: subscribed.headers.get('content-type'), body: '' },
        await look(
          await call(
            `${REST_PATH}/tasks?status=TASK_STATE_INPUT_REQUIRED&pageSize=5&includeArtifacts=true`,
            GET,
          ),
        ),
        await look(await call(`${REST_PATH}/tasks?status=6&pageSize=5`, GET)),
        await look(await call(`${REST_PATH}/tasks?pageSize=abc`, GET)),
        await look(await call(`${REST_PATH}/tasks?pageSize=101`, GET)),
        await look(await call(`${REST_PATH}/tasks/${id}?historyLength=-1`, GET)),
        await look(
          await call(`${REST_PATH}/tenant-a/message:send`, post({ message: message('echo') })),
        ),
        await look(
          await call(`${REST_PATH}/message:send`, { method: 'POST', headers: JSON_HEADERS }),
        ),
        await look(await call(`${REST_PATH}/message:stream`, post({ message: message('ext') }))),
        await look(await call(`${REST_PATH}/message:stream`, post({ message: message('boom') }))),
        await look(await call(`${REST_PATH}/tasks/${id}:cancel`, post({}))),
      ];
    });
    expect(actual).toEqual(expected);
    expect(expected[10]?.body).toContain('event: error');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a JSON-RPC stream that breaks after its first event ends as Express ends it
   *   Given a task whose store fails once it is working, on Express and on the adapter
   *   When each is sent SendStreamingMessage for it
   *   Then both stream the same events, the last an error
   * Requirement: docs/specs/issue-14/requirements.md R2.3
   */
  test('JSON-RPC stream that breaks', async () => {
    const [expected, actual] = await both(async (call, look) => [
      await look(
        await call(JSONRPC_PATH, rpc('SendStreamingMessage', { message: message('boom') })),
      ),
    ]);
    expect(actual).toEqual(expected);
    expect(expected[0]?.body).toContain('store is down');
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
