/**
 * What both bindings of the HTTP adapter share: reading a request as Express's body
 * parser and the SDK's context builder see it, and writing JSON and Server-Sent Events
 * responses as Express writes them.
 */
import {
  A2A_VERSION_HEADER,
  Extensions,
  HTTP_EXTENSION_HEADER,
  SSE_HEADERS,
  formatSSEErrorEvent,
  formatSSEEvent,
} from '@a2a-js/sdk';
import type { A2ARequestHandler, ServerCallContext, User } from '@a2a-js/sdk/server';
import { defaultServerCallContextBuilder, validateVersion } from '@a2a-js/sdk/server';

/** What the adapter serves. */
export interface A2aFetchOptions {
  readonly requestHandler: A2ARequestHandler;
  /** Who is calling: the Fetch counterpart of the SDK's Express `userBuilder`. */
  readonly userBuilder: (request: Request) => Promise<User>;
}

export const JSON_CONTENT_TYPE = 'application/json';

/** Whether `value` is an object whose properties can be read and set. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Express's `res.json`: the body as JSON, the content type given a UTF-8 charset. */
export function json(
  status: number,
  body: unknown,
  type: string = JSON_CONTENT_TYPE,
  headers?: Headers,
): Response {
  const all = new Headers(headers);
  all.set('content-type', `${type}; charset=utf-8`);
  return new Response(JSON.stringify(body), { status, headers: all });
}

/** Neither binding serves the path. Express answers with an HTML page; the status is what counts. */
export function notFound(): Response {
  return new Response('Not Found', { status: 404 });
}

/** The media type of a `Content-Type` value, without parameters, lower-cased. */
export function mediaType(contentType: string): string {
  return (contentType.split(';', 1)[0] ?? '').trim().toLowerCase();
}

/**
 * The request body as `express.json()` leaves it in `req.body`: absent when the request
 * has none, `{}` when it is empty. `strict` refuses anything but an object or an array.
 *
 * @throws SyntaxError when the body is not JSON.
 */
export async function jsonBody(request: Request, strict: boolean): Promise<unknown> {
  if (request.body === null) {
    return undefined;
  }
  const text = await request.text();
  if (text === '') {
    return {};
  }
  if (strict && !/^[\t\n\r ]*[[{]/u.test(text)) {
    throw new SyntaxError('strict violation');
  }
  return JSON.parse(text);
}

/**
 * The server's view of the call, built as both Express handlers build it, after the
 * agent card is asked whether it speaks the requested version on `binding`.
 *
 * @throws VersionNotSupportedError when it does not.
 */
export async function callContext(
  request: Request,
  options: A2aFetchOptions,
  binding: 'JSONRPC' | 'HTTP+JSON',
  tenant?: string,
): Promise<ServerCallContext> {
  const { headers } = request;
  const requestedVersion = headers.get(A2A_VERSION_HEADER) ?? '';
  const context = defaultServerCallContextBuilder({
    extensions: Extensions.parseServiceParameter(headers.get(HTTP_EXTENSION_HEADER) ?? undefined),
    user: await options.userBuilder(request),
    // Lower-case names, as Express hands `req.headers` over.
    headers: Object.fromEntries(headers.entries()),
    ...(requestedVersion === '' ? {} : { requestedVersion }),
    ...(tenant === undefined ? {} : { tenant }),
  });
  validateVersion(context.requestedVersion, await options.requestHandler.getAgentCard(), binding);
  return context;
}

/** The extensions the call activated, as Express sets them on the response. */
export function extensionHeaders(context: ServerCallContext): Headers {
  const headers = new Headers();
  for (const uri of context.activatedExtensions ?? []) {
    headers.append(HTTP_EXTENSION_HEADER, uri);
  }
  return headers;
}

/**
 * A Server-Sent Events response whose first event has already been read, so an error
 * before it could still be answered with a status. An error later becomes an `error`
 * event and ends the stream. When the client goes away the source is ended, releasing
 * the handler's subscription.
 */
export function sse<T>(
  first: IteratorResult<T, unknown>,
  source: AsyncIterator<T, unknown>,
  frame: (event: T) => unknown,
  failure: (error: unknown) => unknown,
  extra: Headers,
): Response {
  const encoder = new TextEncoder();
  let pending: IteratorResult<T, unknown> | null = first;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
      try {
        const next = pending ?? (await source.next());
        pending = null;
        if (next.done === true) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(formatSSEEvent(frame(next.value))));
      } catch (error: unknown) {
        controller.enqueue(encoder.encode(formatSSEErrorEvent(failure(error))));
        controller.close();
      }
    },
    async cancel(): Promise<void> {
      await source.return?.();
    },
  });
  const headers = new Headers(SSE_HEADERS);
  for (const [name, value] of extra) {
    headers.append(name, value);
  }
  return new Response(body, { status: 200, headers });
}

/** Calls `done` once the response body has been sent in full, or the caller went away. */
export function whenSent(response: Response, done: () => void): Response {
  if (response.body === null) {
    done();
    return response;
  }
  const source: ReadableStream<Uint8Array> = response.body;
  const reader = source.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller): Promise<void> {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          done();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        controller.error(error);
        done();
      }
    },
    async cancel(reason): Promise<void> {
      done();
      await reader.cancel(reason);
    },
  });
  return new Response(body, response);
}
