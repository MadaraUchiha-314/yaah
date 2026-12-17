/**
 * The HTTP+JSON binding of the HTTP adapter: `restHandler` of
 * `@a2a-js/sdk/server/express`, route for route. The SDK keeps its REST transport
 * handler inside its Express bundle, so the routing and the request checks are written
 * again here; the codecs and the error mapping are the SDK's own.
 */
import {
  A2A_CONTENT_TYPE,
  AgentCard,
  ListTaskPushNotificationConfigsResponse,
  SendMessageRequest,
  SendMessageResponse,
  StreamResponse,
  Task,
  TaskPushNotificationConfig,
  TaskState,
  taskStateFromJSON,
} from '@a2a-js/sdk';
import {
  A2AError,
  ContentTypeNotSupportedError,
  PushNotificationNotSupportedError,
  RequestMalformedError,
  restStatusFor,
  toRestErrorBody,
} from '@a2a-js/sdk/errors';
import type { A2ARequestHandler, ServerCallContext } from '@a2a-js/sdk/server';

import type { A2aFetchOptions } from './http-adapter-wire.ts';
import {
  JSON_CONTENT_TYPE,
  callContext,
  extensionHeaders,
  isRecord,
  json,
  jsonBody,
  mediaType,
  notFound,
  sse,
} from './http-adapter-wire.ts';

/** One REST call, as a route sees it. */
interface RestCall {
  readonly body: unknown;
  readonly query: URLSearchParams;
  /** The path's `taskId` and `configId`, decoded. */
  readonly taskId: string;
  readonly configId: string;
  /**
   * Express's `req.query.tenant || ""`. The SDK's tenant middleware writes the path's
   * tenant into `req.query`, but Express 5 parses the query anew on every read, so the
   * write is lost: only the query's own `tenant` counts.
   */
  readonly tenant: string;
  readonly handler: A2ARequestHandler;
  context(): Promise<ServerCallContext>;
}

type RestRoute = (call: RestCall) => Promise<Response>;

function restJson(status: number, body: unknown, context: ServerCallContext): Response {
  return json(status, body, A2A_CONTENT_TYPE, extensionHeaders(context));
}

function restError(error: unknown, headers?: Headers): Response {
  const status = restStatusFor(error);
  return json(status, toRestErrorBody(error, status), A2A_CONTENT_TYPE, headers);
}

/** `RestTransportHandler.validateSendMessageRequest`. */
function sendRequest(body: unknown): SendMessageRequest {
  const params = SendMessageRequest.fromJSON(body ?? {});
  if (params.message === undefined) {
    throw new RequestMalformedError('message is required');
  }
  if (params.message.messageId === '') {
    throw new RequestMalformedError('message.messageId is required');
  }
  return params;
}

/** `RestTransportHandler.parseHistoryLength`. */
function historyLength(value: string): number {
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- the SDK reads "12abc" as 12
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    throw new RequestMalformedError('historyLength must be a valid integer');
  }
  if (parsed < 0) {
    throw new RequestMalformedError('historyLength must be non-negative');
  }
  return parsed;
}

/** `RestTransportHandler.parsePageSize`. */
function pageSize(value: string): number {
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- the SDK reads "12abc" as 12
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || String(parsed) !== value.trim()) {
    throw new RequestMalformedError('pageSize must be a valid integer');
  }
  if (parsed < 1 || parsed > 100) {
    throw new RequestMalformedError('pageSize must be between 1 and 100');
  }
  return parsed;
}

/** `sendStreamResponse` of the SDK's REST handler. */
async function restStream(
  stream: AsyncGenerator<StreamResponse, void, undefined>,
  context: ServerCallContext,
): Promise<Response> {
  let first: IteratorResult<StreamResponse, void>;
  try {
    first = await stream.next();
  } catch (error: unknown) {
    return restError(error, extensionHeaders(context));
  }
  return sse(
    first,
    stream,
    (event: StreamResponse) => StreamResponse.toJSON(event),
    (error: unknown) => toRestErrorBody(error, restStatusFor(error)),
    extensionHeaders(context),
  );
}

async function sendMessage(call: RestCall): Promise<Response> {
  const context = await call.context();
  const result = await call.handler.sendMessage(sendRequest(call.body), context);
  // `ToProto.messageSendResult` of the SDK.
  let payload: SendMessageResponse['payload'] = undefined;
  if ('messageId' in result) {
    payload = { $case: 'message', value: result };
  } else if ('artifacts' in result) {
    payload = { $case: 'task', value: result };
  } else {
    throw new A2AError('Invalid SendMessageResult type');
  }
  return restJson(200, SendMessageResponse.toJSON({ payload }), context);
}

async function streamMessage(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = sendRequest(call.body);
  return restStream(call.handler.sendMessageStream(params, context), context);
}

async function subscribe(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = { id: call.taskId, tenant: call.tenant };
  return restStream(call.handler.resubscribe(params, context), context);
}

async function cancelTask(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = { id: call.taskId, tenant: call.tenant, metadata: {} };
  return restJson(200, Task.toJSON(await call.handler.cancelTask(params, context)), context);
}

async function getTask(call: RestCall): Promise<Response> {
  const context = await call.context();
  const length = call.query.get('historyLength');
  const params = {
    id: call.taskId,
    tenant: call.tenant,
    ...(length === null ? {} : { historyLength: historyLength(length) }),
  };
  return restJson(200, Task.toJSON(await call.handler.getTask(params, context)), context);
}

/** A query parameter, unless it is absent or empty. */
function given(query: URLSearchParams, name: string): string | undefined {
  const value = query.get(name);
  return value === null || value === '' ? undefined : value;
}

async function listTasks(call: RestCall): Promise<Response> {
  const context = await call.context();
  const { query } = call;
  const status = given(query, 'status');
  const size = given(query, 'pageSize');
  const length = given(query, 'historyLength');
  const includeArtifacts = query.get('includeArtifacts') === 'true';
  const result = await call.handler.listTasks(
    {
      tenant: call.tenant,
      contextId: query.get('contextId') ?? '',
      status:
        status === undefined
          ? TaskState.TASK_STATE_UNSPECIFIED
          : taskStateFromJSON(Number.isNaN(Number(status)) ? status : Number(status)),
      pageSize: size === undefined ? undefined : pageSize(size),
      pageToken: query.get('pageToken') ?? '',
      historyLength: length === undefined ? undefined : historyLength(length),
      statusTimestampAfter: given(query, 'statusTimestampAfter'),
      includeArtifacts,
    },
    context,
  );
  // `serializeListTasksResponse` of the SDK: every field, and artifacts when asked for.
  const tasks = result.tasks.map((task: Task) => {
    const serialized = Task.toJSON(task);
    return includeArtifacts && isRecord(serialized) && serialized['artifacts'] === undefined
      ? { ...serialized, artifacts: [] }
      : serialized;
  });
  const { nextPageToken, pageSize: listed, totalSize } = result;
  return restJson(200, { tasks, nextPageToken, pageSize: listed, totalSize }, context);
}

async function createPushConfig(call: RestCall): Promise<Response> {
  const context = await call.context();
  const body = isRecord(call.body) ? call.body : {};
  const params = TaskPushNotificationConfig.fromJSON({ ...body, taskId: call.taskId });
  const card = await call.handler.getAgentCard();
  if (card.capabilities?.pushNotifications !== true) {
    throw new PushNotificationNotSupportedError();
  }
  const result = await call.handler.createTaskPushNotificationConfig(params, context);
  return restJson(201, TaskPushNotificationConfig.toJSON(result), context);
}

async function listPushConfigs(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = { taskId: call.taskId, pageSize: 0, pageToken: '', tenant: call.tenant };
  const result = await call.handler.listTaskPushNotificationConfigs(params, context);
  return restJson(200, ListTaskPushNotificationConfigsResponse.toJSON(result), context);
}

async function getPushConfig(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = { taskId: call.taskId, id: call.configId, tenant: call.tenant };
  const result = await call.handler.getTaskPushNotificationConfig(params, context);
  return restJson(200, TaskPushNotificationConfig.toJSON(result), context);
}

async function deletePushConfig(call: RestCall): Promise<Response> {
  const context = await call.context();
  const params = { taskId: call.taskId, id: call.configId, tenant: call.tenant };
  await call.handler.deleteTaskPushNotificationConfig(params, context);
  // `res.status(204).end()` after the router set the content type.
  const headers = extensionHeaders(context);
  headers.set('content-type', A2A_CONTENT_TYPE);
  return new Response(null, { status: 204, headers });
}

async function extendedCard(call: RestCall): Promise<Response> {
  const context = await call.context();
  const card = await call.handler.getAuthenticatedExtendedAgentCard(
    { tenant: call.tenant },
    context,
  );
  return restJson(200, AgentCard.toJSON(card), context);
}

/**
 * A path of the SDK's REST router, with the optional `/:tenant` prefix each route is
 * also registered under. Like Express: case-insensitive, trailing slash allowed.
 */
function route(path: string): RegExp {
  const params = path.replaceAll(/:(taskId|configId)/gu, '(?<$1>[^/]+?)');
  return new RegExp(`^(?:/(?<tenant>[^/]+?))?${params}/?$`, 'iu');
}

/** The SDK's REST routes, in the order its router registers them. */
const ROUTES: readonly (readonly [readonly string[], RegExp, RestRoute])[] = [
  [['GET'], route('/extendedAgentCard'), extendedCard],
  [['POST'], route('/message:send'), sendMessage],
  [['POST'], route('/message:stream'), streamMessage],
  [['GET', 'POST'], route('/tasks/:taskId:subscribe'), subscribe],
  [['POST'], route('/tasks/:taskId:cancel'), cancelTask],
  [['GET'], route('/tasks/:taskId'), getTask],
  [['GET'], route('/tasks'), listTasks],
  [['POST'], route('/tasks/:taskId/pushNotificationConfigs'), createPushConfig],
  [['GET'], route('/tasks/:taskId/pushNotificationConfigs'), listPushConfigs],
  [['GET'], route('/tasks/:taskId/pushNotificationConfigs/:configId'), getPushConfig],
  [['DELETE'], route('/tasks/:taskId/pushNotificationConfigs/:configId'), deletePushConfig],
];

/** The first route serving `method` on `path`, with what the path named. */
function match(
  method: string,
  path: string,
): { run: RestRoute; groups: Partial<Record<string, string>> } | undefined {
  // Express answers HEAD with a GET route.
  const asked = method === 'HEAD' ? 'GET' : method;
  for (const [methods, pattern, run] of ROUTES) {
    const groups = methods.includes(asked) ? pattern.exec(path)?.groups : undefined;
    if (groups !== undefined) {
      return { run, groups };
    }
  }
  return undefined;
}

/**
 * The router's middleware before any route: the content-type guard and the body parser.
 * Returns the parsed body, or the refusal.
 */
async function restBody(request: Request): Promise<{ body: unknown } | Response> {
  const contentType = request.headers.get('content-type');
  if (contentType === null) {
    return { body: undefined };
  }
  const type = mediaType(contentType);
  if (type !== JSON_CONTENT_TYPE && type !== A2A_CONTENT_TYPE) {
    const error = new ContentTypeNotSupportedError(
      `Unsupported Content-Type "${contentType}"; expected application/json or application/a2a+json.`,
    );
    return json(400, toRestErrorBody(error, 400), A2A_CONTENT_TYPE);
  }
  try {
    return { body: await jsonBody(request, false) };
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    const malformed = new RequestMalformedError('Invalid JSON payload.');
    return json(400, toRestErrorBody(malformed, 400), A2A_CONTENT_TYPE);
  }
}

/** Answers a request for `path`, relative to the REST binding's base path. */
export async function rest(
  request: Request,
  path: string,
  options: A2aFetchOptions,
): Promise<Response> {
  const parsed = await restBody(request);
  if (parsed instanceof Response) {
    return parsed;
  }
  const found = match(request.method, path);
  if (found === undefined) {
    return notFound();
  }
  const query = new URL(request.url).searchParams;
  const { groups } = found;
  try {
    // shortcut: a malformed %-escape in the path is answered 500 here; Express answers 400.
    const [tenant, taskId, configId] = [groups['tenant'], groups['taskId'], groups['configId']].map(
      (value: string | undefined) => (value === undefined ? undefined : decodeURIComponent(value)),
    );
    if (tenant !== undefined && isRecord(parsed.body)) {
      parsed.body['tenant'] = tenant;
    }
    return await found.run({
      body: parsed.body,
      query,
      taskId: taskId ?? '',
      configId: configId ?? '',
      tenant: query.get('tenant') ?? '',
      handler: options.requestHandler,
      context: () => callContext(request, options, 'HTTP+JSON', tenant),
    });
  } catch (error: unknown) {
    return restError(error);
  }
}
