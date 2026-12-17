/**
 * The guarded fetch: every outbound call the harness makes on a Worker goes through it
 * (providers, MCP clients, A2A sub-agents). It allows only `https:` URLs whose origin is
 * not the Worker's own, and follows redirects itself so that every hop is checked again.
 *
 * The caller's `redirect` is honoured: `error` throws on a redirect, and `manual` returns
 * the redirect unfollowed — how the MCP client follows same-origin redirects only, calling
 * this fetch again for each hop.
 */
import type { FetchLike } from '../harness/models/llm/openai/content.ts';
import { YaahError } from '../kernel/errors.ts';
import { t } from '../kernel/strings.ts';
import { URL_REFUSED, isAllowedUrl } from './settings-rules.ts';

/** The most redirects one call follows, as hops after the first request. */
export const MAX_REDIRECTS = 5;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Headers that carry a key, dropped when a redirect leaves the origin they were sent to. */
const KEY_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key'];

function refuse(url: URL): never {
  // The origin only: the URL's path, query and user info may hold a credential.
  const origin = `${url.protocol}//${url.host}`;
  throw new YaahError(URL_REFUSED, t('error.fetch.url-refused', { origin }));
}

/**
 * A `fetch` for the harness on the Worker at `ownOrigin`.
 *
 * @throws YaahError `config.url-refused` before any call to a refused URL, first or
 *   redirected; `fetch.too-many-redirects` after {@link MAX_REDIRECTS} redirects;
 *   `fetch.redirected` on a redirect when the caller asked for `redirect: 'error'`.
 */
export function guardedFetch(ownOrigin: string, fetchImpl: FetchLike = fetch): FetchLike {
  return async (input, init) => {
    // Checked before `new Request`: Node's Request throws on user info, echoing the whole URL.
    const raw = URL.parse(input instanceof Request ? input.url : String(input));
    if (raw === null || !isAllowedUrl(raw.href, ownOrigin)) {
      refuse(raw ?? new URL('invalid:'));
    }
    // Read here, not from the Request: workerd's Request refuses `redirect: 'error'`.
    const { redirect: asked, ...rest } = init ?? {};
    const mode = asked ?? (input instanceof Request ? input.redirect : 'follow');
    // Two calls: Bun's Request type has no overload for a URL or for the union.
    const first =
      input instanceof Request ? new Request(input, rest) : new Request(String(input), rest);
    // Buffered once, so a 307 or 308 can send it again. Outbound bodies are small JSON.
    const body = first.body === null ? null : await first.arrayBuffer();
    let url = new URL(first.url);
    let method = first.method;
    let headers = new Headers(first.headers);
    for (let hop = 0; ; hop += 1) {
      if (!isAllowedUrl(url.href, ownOrigin)) {
        refuse(url);
      }
      const keepsBody = method !== 'GET' && method !== 'HEAD';
      // oxlint-disable-next-line no-await-in-loop -- each hop depends on the one before
      const response = await fetchImpl(url.href, {
        method,
        headers,
        body: keepsBody ? body : null,
        redirect: 'manual',
        signal: first.signal,
      });
      const location = response.headers.get('location');
      if (!REDIRECTS.has(response.status) || location === null || mode === 'manual') {
        return response;
      }
      if (mode === 'error') {
        throw new YaahError('fetch.redirected', t('error.fetch.redirected'));
      }
      if (hop === MAX_REDIRECTS) {
        throw new YaahError('fetch.too-many-redirects', t('error.fetch.too-many-redirects'));
      }
      const next = new URL(location, url);
      // As the Fetch standard does: 303, and 301/302 after a POST, become a GET.
      if (
        response.status === 303 ||
        (response.status !== 307 && response.status !== 308 && method === 'POST')
      ) {
        method = method === 'HEAD' ? 'HEAD' : 'GET';
        headers = new Headers(headers);
        headers.delete('content-type');
      }
      if (next.origin !== url.origin) {
        headers = new Headers(headers);
        for (const name of KEY_HEADERS) {
          headers.delete(name);
        }
      }
      url = next;
    }
  };
}
