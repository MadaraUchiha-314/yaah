/**
 * The HTTP adapter of the Workers build: serves both A2A bindings — JSON-RPC on `/a2a`,
 * HTTP+JSON under `/a2a/rest` — from a Fetch `Request` to a Fetch `Response`, without
 * Express or `node:http`. It answers as the SDK's Express handlers (`jsonRpcHandler`,
 * `restHandler`) do: the same statuses, content types, bodies and SSE framing.
 * `test/contract/http-adapter.test.ts` holds the two side by side.
 */
import { A2A_ERROR_CODE, ContentTypeNotSupportedError } from '@a2a-js/sdk/errors';
import { JsonRpcTransportHandler } from '@a2a-js/sdk/server';

import { JSONRPC_PATH, REST_PATH } from '../app/api-server/agent-card.ts';
import { rest } from './http-adapter-rest.ts';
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

export type { A2aFetchOptions } from './http-adapter-wire.ts';

/** Answers one request; a path or method neither binding serves is 404. */
export type A2aFetchHandler = (request: Request) => Promise<Response>;

function rpcError(error: unknown): ReturnType<typeof JsonRpcTransportHandler.mapToJSONRPCError> {
  return JsonRpcTransportHandler.mapToJSONRPCError(error);
}

/** The JSON-RPC answer to the parsed `body`: one response, or a stream of them. */
async function rpcAnswer(
  request: Request,
  body: unknown,
  options: A2aFetchOptions,
  transport: JsonRpcTransportHandler,
): Promise<Response> {
  // Express answers errors with `req.body?.id || null`.
  const rawId = isRecord(body) ? body['id'] : undefined;
  // oxlint-disable-next-line typescript/strict-boolean-expressions, typescript/prefer-nullish-coalescing -- falsy ids too
  const id = rawId || null;
  const failure = (error: unknown): object => ({ jsonrpc: '2.0', id, error: rpcError(error) });
  try {
    const context = await callContext(request, options, 'JSONRPC');
    // Express hands over whatever `express.json()` parsed; the transport refuses the rest.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SDK checks it
    const answer = await transport.handle(body as Record<string, unknown>, context);
    const headers = extensionHeaders(context);
    if (!(Symbol.asyncIterator in answer)) {
      return json(200, answer, JSON_CONTENT_TYPE, headers);
    }
    let first: IteratorResult<unknown, unknown>;
    try {
      first = await answer.next();
    } catch (error: unknown) {
      return json(200, failure(error), JSON_CONTENT_TYPE, headers);
    }
    return sse(first, answer, (event: unknown) => event, failure, headers);
  } catch (error: unknown) {
    const serverFault = rpcError(error).code === A2A_ERROR_CODE.INTERNAL_ERROR;
    return json(serverFault ? 500 : 200, failure(error));
  }
}

/** The JSON-RPC binding: `jsonRpcHandler` of `@a2a-js/sdk/server/express`. */
async function jsonRpc(
  request: Request,
  options: A2aFetchOptions,
  transport: JsonRpcTransportHandler,
): Promise<Response> {
  const contentType = request.headers.get('content-type');
  if (contentType === null) {
    return rpcAnswer(request, undefined, options, transport);
  }
  if (mediaType(contentType) !== JSON_CONTENT_TYPE) {
    const error = new ContentTypeNotSupportedError(
      `Unsupported Content-Type "${contentType}"; expected application/json.`,
    );
    return json(200, { jsonrpc: '2.0', id: null, error: rpcError(error) });
  }
  let body: unknown = undefined;
  try {
    body = await jsonBody(request, true);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    const parseError = { code: A2A_ERROR_CODE.PARSE_ERROR, message: 'Invalid JSON payload.' };
    return json(200, { jsonrpc: '2.0', id: null, error: parseError });
  }
  return rpcAnswer(request, body, options, transport);
}

/**
 * Builds the adapter over `options.requestHandler`: JSON-RPC answers POST on `/a2a`,
 * HTTP+JSON every route under `/a2a/rest`.
 */
export function a2aFetchHandler(options: A2aFetchOptions): A2aFetchHandler {
  const transport = new JsonRpcTransportHandler(options.requestHandler);
  return (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (path.startsWith(`${REST_PATH}/`)) {
      return rest(request, path.slice(REST_PATH.length), options);
    }
    if ((path === JSONRPC_PATH || path === `${JSONRPC_PATH}/`) && request.method === 'POST') {
      return jsonRpc(request, options, transport);
    }
    return Promise.resolve(notFound());
  };
}
