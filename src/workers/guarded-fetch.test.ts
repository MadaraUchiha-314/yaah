import { describe, expect, test } from 'bun:test';

import { YaahError } from '../kernel/errors.ts';
import { MAX_REDIRECTS, guardedFetch } from './guarded-fetch.ts';
import { URL_REFUSED } from './settings-rules.ts';

const ORIGIN = 'https://yaah.example.workers.dev';

/** A fake network: answers from `routes` by URL and records every request it is sent. */
function network(routes: Record<string, () => Response>): {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  calls: Request[];
} {
  const calls: Request[] = [];
  return {
    calls,
    fetch: (input, init) => {
      const request =
        input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      calls.push(request);
      const route = routes[request.url];
      return Promise.resolve(
        route === undefined ? new Response('missing', { status: 404 }) : route(),
      );
    },
  };
}

const redirect =
  (location: string, status = 302) =>
  (): Response =>
    new Response(null, { status, headers: { location } });

async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('guardedFetch', () => {
  test('passes an https call to another origin through, with redirects manual', async () => {
    const net = network({ 'https://api.example/v1': () => new Response('ok') });
    const response = await guardedFetch(ORIGIN, net.fetch)('https://api.example/v1', {
      method: 'POST',
      body: '{"a":1}',
    });
    expect(await response.text()).toBe('ok');
    expect(net.calls.map((call) => [call.method, call.url, call.redirect])).toEqual([
      ['POST', 'https://api.example/v1', 'manual'],
    ]);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a plain-http, self-origin or redirecting URL is refused
   *   Given the harness on a Worker, calling out through the guarded fetch
   *   When it is asked to call a plain-http URL, the Worker's own origin, or an https URL
   *     that redirects to either
   *   Then the call fails with config.url-refused, naming the origin and no credentials
   *   And no outbound call is made to the refused URL
   * Requirement: docs/specs/issue-14/requirements.md R6.7
   */
  test.each([
    ['plain http', 'http://api.example/v1', 0],
    ['own origin', `${ORIGIN}/a2a`, 0],
    ['not http at all', 'file:///etc/passwd', 0],
    ['redirect to http', 'https://api.example/to-http', 1],
    ['redirect to own origin', 'https://api.example/to-self', 1],
    ['relative redirect to a refused hop', 'https://api.example/hop', 2],
  ])('a %s URL is refused, with no outbound call to it', async (_name, url, allowedCalls) => {
    const net = network({
      'https://api.example/to-http': redirect('http://api.example/v1'),
      'https://api.example/to-self': redirect(`${ORIGIN}/a2a`, 307),
      'https://api.example/hop': redirect('/to-http', 301),
    });
    const error = await failure(guardedFetch(ORIGIN, net.fetch)(url));
    expect(error).toBeInstanceOf(YaahError);
    expect(error instanceof YaahError ? error.code : '').toBe(URL_REFUSED);
    expect(net.calls.length).toBe(allowedCalls);
    expect(net.calls.every((call) => call.url.startsWith('https://api.example/'))).toBe(true);
  });

  test('names the origin of a refused URL, never its credentials or path', async () => {
    const net = network({});
    const error = await failure(
      guardedFetch(ORIGIN, net.fetch)('http://user:secret@api.example/v1?key=sk-1'),
    );
    const message = error instanceof Error ? error.message : '';
    expect(message).toContain('http://api.example');
    expect(message).not.toContain('secret');
    expect(message).not.toContain('sk-1');
  });

  test('follows an allowed redirect itself, re-sending the body for a 307', async () => {
    const net = network({
      'https://api.example/old': redirect('https://api2.example/new', 307),
      'https://api2.example/new': () => new Response('moved'),
    });
    const response = await guardedFetch(ORIGIN, net.fetch)('https://api.example/old', {
      method: 'POST',
      body: 'payload',
    });
    expect(await response.text()).toBe('moved');
    expect(net.calls.map((call) => [call.method, call.url])).toEqual([
      ['POST', 'https://api.example/old'],
      ['POST', 'https://api2.example/new'],
    ]);
    expect(await net.calls[1]?.text()).toBe('payload');
  });

  test('turns a 303 into a GET with no body, and drops the key on a cross-origin hop', async () => {
    const net = network({
      'https://api.example/form': redirect('https://other.example/done', 303),
      'https://other.example/done': () => new Response('done'),
    });
    await guardedFetch(ORIGIN, net.fetch)('https://api.example/form', {
      method: 'POST',
      body: 'x',
      headers: { authorization: 'Bearer sk-1', 'x-api-key': 'sk-2', accept: 'text/plain' },
    });
    const hop = net.calls[1];
    expect([hop?.method, hop?.body]).toEqual(['GET', null]);
    expect(hop?.headers.get('authorization')).toBeNull();
    expect(hop?.headers.get('x-api-key')).toBeNull();
    expect(hop?.headers.get('accept')).toBe('text/plain');
  });

  test(`stops after ${String(MAX_REDIRECTS)} redirects`, async () => {
    const net = network({ 'https://api.example/loop': redirect('https://api.example/loop') });
    const error = await failure(guardedFetch(ORIGIN, net.fetch)('https://api.example/loop'));
    expect(error instanceof YaahError ? error.code : '').toBe('fetch.too-many-redirects');
    expect(net.calls.length).toBe(MAX_REDIRECTS + 1);
  });

  describe("honours the caller's redirect mode", () => {
    const routes = (): Record<string, () => Response> => ({
      'https://api.example/old': redirect('https://api2.example/new', 307),
      'https://api.example/to-http': redirect('http://api.example/v1'),
      'https://api2.example/new': () => new Response('moved'),
    });

    test("'manual' returns the redirect unfollowed, as the MCP client asks", async () => {
      const net = network(routes());
      const fetcher = guardedFetch(ORIGIN, net.fetch);
      for (const url of ['https://api.example/old', 'https://api.example/to-http']) {
        // oxlint-disable-next-line no-await-in-loop -- one call after the other
        const response = await fetcher(url, { redirect: 'manual' });
        expect(response.status).toBe(url.endsWith('old') ? 307 : 302);
      }
      expect(net.calls.map((call) => call.url)).toEqual([
        'https://api.example/old',
        'https://api.example/to-http',
      ]);
    });

    test("'manual' on a Request input is honoured too", async () => {
      const net = network(routes());
      const request = new Request('https://api.example/old', { redirect: 'manual' });
      expect((await guardedFetch(ORIGIN, net.fetch)(request)).status).toBe(307);
      expect(net.calls).toHaveLength(1);
    });

    test("'error' throws on a redirect, and calls nothing else", async () => {
      const net = network(routes());
      const error = await failure(
        guardedFetch(ORIGIN, net.fetch)('https://api.example/old', { redirect: 'error' }),
      );
      expect(error instanceof YaahError ? error.code : '').toBe('fetch.redirected');
      expect(net.calls).toHaveLength(1);
      const plain = await guardedFetch(ORIGIN, net.fetch)('https://api2.example/new', {
        redirect: 'error',
      });
      expect(await plain.text()).toBe('moved');
    });

    test("'follow' follows, still refusing a refused hop", async () => {
      const net = network(routes());
      const fetcher = guardedFetch(ORIGIN, net.fetch);
      const response = await fetcher('https://api.example/old', { redirect: 'follow' });
      expect(await response.text()).toBe('moved');
      const error = await failure(fetcher('https://api.example/to-http', { redirect: 'follow' }));
      expect(error instanceof YaahError ? error.code : '').toBe(URL_REFUSED);
      expect(net.calls.some((call) => call.url.startsWith('http:'))).toBe(false);
    });
  });
});
