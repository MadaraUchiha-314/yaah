import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

import type { Env } from '../../../src/workers/worker.ts';
import type { Browser } from '../support.ts';
import {
  ADDRESS,
  frontRpc,
  headersOf,
  message,
  resultOf,
  scriptedBrowser,
  sentTaskId,
  viaWorker,
} from '../support.ts';

const CARD = '/.well-known/agent-card.json';

/** Object bindings that count every use and reach no object. */
function unreachable(): { vars: Partial<Env>; calls: () => number } {
  let calls = 0;
  const binding = {
    idFromName: (): never => {
      calls += 1;
      throw new Error('no object may be called');
    },
    get: (): never => {
      calls += 1;
      throw new Error('no object may be called');
    },
  };
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a counting stand-in
    vars: { SESSIONS: binding, ADMISSION: binding } as unknown as Partial<Env>,
    calls: () => calls,
  };
}

/** A JSON-RPC request of `browser`, with `extra` headers over its own. */
function rpcInit(browser: Browser, extra: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: {
      ...headersOf(browser),
      'content-type': 'application/json',
      'a2a-version': '1.0',
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks', params: {} }),
  };
}

async function codeOf(response: Response): Promise<unknown> {
  const body: { code?: unknown; stack?: unknown } = await response.json();
  expect(body.stack).toBeUndefined();
  return body.code;
}

describe('the Worker front keeps callers in bounds', () => {
  /**
   * Feature: Cloudflare Workers build — abuse case 2
   * Scenario: another browser's task does not exist
   *   Given browser A with a task
   *   When browser B asks for it with GetTask, cancels it, lists tasks and subscribes to it
   *     (the web chat's /?attach)
   *   Then each answer is as if the task did not exist
   *   And A's task is still there and not cancelled
   * Requirement: docs/specs/issue-14/requirements.md R6.5 (abuse case 2)
   */
  test("another browser's task does not exist", async () => {
    const a = scriptedBrowser();
    const b = scriptedBrowser();
    const id = sentTaskId(
      await resultOf(await frontRpc(a, 'SendMessage', { message: message('hi') })),
    );
    for (const method of ['GetTask', 'CancelTask', 'SubscribeToTask']) {
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      const text = await (await frontRpc(b, method, { id })).text();
      expect(text).toContain('"error"');
      expect(text).not.toContain('"result"');
    }
    const listed = await resultOf(await frontRpc(b, 'ListTasks', {}));
    expect(JSON.stringify(listed)).not.toContain(id);
    const own: { id?: string; status?: { state?: string } } = await resultOf(
      await frontRpc(a, 'GetTask', { id }),
    );
    expect(own.id).toBe(id);
    expect(own.status?.state).not.toBe('TASK_STATE_CANCELED');
  });

  /**
   * Feature: Cloudflare Workers build — abuse case 5
   * Scenario: a missing or wrong token is refused
   *   Given a Worker with YAAH_ACCESS_TOKEN set
   *   When a request carries no token, a wrong one, or one in another scheme
   *   Then it is refused with 401 auth.token
   *   And no object is called
   * Requirement: docs/specs/issue-14/requirements.md R6.4 (abuse case 5)
   */
  test('a missing or wrong token is refused', async () => {
    const objects = unreachable();
    const vars = { ...objects.vars, YAAH_ACCESS_TOKEN: 'operator-token' };
    const browser = scriptedBrowser();
    for (const authorization of [undefined, 'Bearer wrong', 'Basic operator-token', 'Bearer ']) {
      const extra = authorization === undefined ? {} : { authorization };
      // oxlint-disable-next-line no-await-in-loop -- one request after another
      const rpc = await viaWorker('/a2a', rpcInit(browser, extra), vars);
      expect(rpc.status).toBe(401);
      // oxlint-disable-next-line no-await-in-loop -- one request after another
      expect(await codeOf(rpc)).toBe('auth.token');
      // oxlint-disable-next-line no-await-in-loop -- one request after another
      const card = await viaWorker(
        CARD,
        { headers: { 'cf-connecting-ip': ADDRESS, ...extra } },
        vars,
      );
      expect(card.status).toBe(401);
    }
    expect(objects.calls()).toBe(0);
  });

  /**
   * Feature: Cloudflare Workers build — abuse case 6
   * Scenario: a cross-origin page is refused
   *   Given a page on another origin
   *   When it calls /a2a or asks for the card
   *   Then it is refused with 403 and the origin guard's error, and no object is called
   *   But an origin listed in YAAH_ALLOWED_ORIGINS passes, and may read the answer
   * Requirement: docs/specs/issue-14/requirements.md R6.4 (abuse case 6)
   */
  test('a cross-origin page is refused', async () => {
    const objects = unreachable();
    const browser = scriptedBrowser();
    const foreign = { origin: 'https://evil.example' };
    const rpc = await viaWorker('/a2a', rpcInit(browser, foreign), objects.vars);
    expect(rpc.status).toBe(403);
    expect(await codeOf(rpc)).toBe('server.origin-rejected');
    const card = await viaWorker(CARD, { headers: { ...foreign, 'cf-connecting-ip': ADDRESS } });
    expect(card.status).toBe(403);
    expect(objects.calls()).toBe(0);
    const allowed = await viaWorker('/a2a', rpcInit(browser, foreign), {
      YAAH_ALLOWED_ORIGINS: 'https://other.example, https://evil.example',
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://evil.example');
  });

  /**
   * Feature: Cloudflare Workers build — fail closed
   * Scenario: missing client address or browser key is refused
   *   Given a request without CF-Connecting-IP (only a forged X-Forwarded-For)
   *   Then it is refused with 400 request.no-client-address
   *   Given a request to /a2a without X-Yaah-Browser, or with a malformed one
   *   Then it is refused with 400 request.no-browser-key
   *   And no object is called
   * Requirement: docs/specs/issue-14/design.md §Security design, fail-closed behaviour
   */
  test('missing client address or browser key is refused', async () => {
    const objects = unreachable();
    const browser = scriptedBrowser();
    const init = rpcInit(browser, { 'x-forwarded-for': ADDRESS });
    const headers = new Headers(init.headers);
    headers.delete('cf-connecting-ip');
    const noAddress = await viaWorker('/a2a', { ...init, headers }, objects.vars);
    expect(noAddress.status).toBe(400);
    expect(await codeOf(noAddress)).toBe('request.no-client-address');
    for (const key of [undefined, 'not-a-key']) {
      const keyless = new Headers(rpcInit(browser).headers);
      if (key === undefined) {
        keyless.delete('x-yaah-browser');
      } else {
        keyless.set('x-yaah-browser', key);
      }
      // oxlint-disable-next-line no-await-in-loop -- one request after another
      const refused = await viaWorker(
        '/a2a',
        { ...rpcInit(browser), headers: keyless },
        objects.vars,
      );
      expect(refused.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- one request after another
      expect(await codeOf(refused)).toBe('request.no-browser-key');
    }
    expect(objects.calls()).toBe(0);
  });

  /**
   * Feature: Cloudflare Workers build — fail closed
   * Scenario: an oversized header is refused
   *   Given a configuration header over its 32 KiB cap
   *   Then the request is refused with 413 request.header-too-large, naming no value
   *   Given a message with more parts than the limit
   *   Then it is refused with 413 and the server build's parts error
   *   And no object is called
   * Requirement: docs/specs/issue-14/design.md §API and schema, refusals
   */
  test('an oversized header is refused', async () => {
    const objects = unreachable();
    const browser = scriptedBrowser();
    const big = 'a'.repeat(32 * 1024 + 4);
    const oversized = await viaWorker(
      '/a2a',
      rpcInit(browser, { 'x-yaah-config': big }),
      objects.vars,
    );
    expect(oversized.status).toBe(413);
    const text = await oversized.text();
    expect(text).toContain('request.header-too-large');
    expect(text).not.toContain(big.slice(0, 64));
    const parts = Array.from({ length: 33 }, () => ({ text: 'x' }));
    const tooMany = await viaWorker(
      '/a2a',
      {
        ...rpcInit(browser),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'SendMessage',
          params: { message: { messageId: 'm', role: 'ROLE_USER', parts } },
        }),
      },
      objects.vars,
    );
    expect(tooMany.status).toBe(413);
    expect(await codeOf(tooMany)).toBe('server.limit.parts');
    expect(objects.calls()).toBe(0);
  });

  /**
   * Feature: Cloudflare Workers build — fail closed
   * Scenario: admission unavailable refuses with 503
   *   Given an admission object that cannot be reached
   *   When a browser calls /a2a
   *   Then it is refused with 503 admission.unavailable
   *   And the session object is not called
   * Requirement: docs/specs/issue-14/design.md §Security design, fail-closed behaviour
   */
  test('admission unavailable refuses with 503', async () => {
    let sessions = 0;
    const vars = {
      ADMISSION: {
        idFromName: (name: string) => env.ADMISSION.idFromName(name),
        get: () => ({
          admit: () => Promise.reject(new Error('unreachable')),
        }),
      },
      SESSIONS: {
        idFromName: (name: string) => env.SESSIONS.idFromName(name),
        get: (): never => {
          sessions += 1;
          throw new Error('the session object may not be called');
        },
      },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stand-in bindings
    const standIns = vars as unknown as Partial<Env>;
    const refused = await viaWorker('/a2a', rpcInit(scriptedBrowser()), standIns);
    expect(refused.status).toBe(503);
    expect(await codeOf(refused)).toBe('admission.unavailable');
    expect(sessions).toBe(0);
  });

  /**
   * Feature: Cloudflare Workers build — abuse case 4, the front's half
   * Scenario: a flood is refused by client address
   *   Given a limit of 2 requests a minute and client address A
   *   When A makes a 3rd request, with a forged X-Forwarded-For naming another address
   *   Then it is refused with 429 server.limit.rate before the session object is called
   *   And client address B is still served
   * Requirement: docs/specs/issue-14/requirements.md R6.6 (abuse case 4)
   */
  test('a flood is refused by client address', async () => {
    let sessions = 0;
    const counted = {
      idFromName: (name: string) => env.SESSIONS.idFromName(name),
      get: (id: DurableObjectId) => {
        sessions += 1;
        return env.SESSIONS.get(id);
      },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a counting stand-in
    const vars = {
      YAAH_MAX_REQUESTS_PER_MINUTE: '2',
      SESSIONS: counted,
    } as unknown as Partial<Env>;
    const browser = scriptedBrowser();
    const flooder = { 'cf-connecting-ip': '198.51.100.40' };
    for (let request = 0; request < 2; request += 1) {
      // oxlint-disable-next-line no-await-in-loop -- requests are counted one after another
      expect((await viaWorker('/a2a', rpcInit(browser, flooder), vars)).status).toBe(200);
    }
    const forged = { ...flooder, 'x-forwarded-for': '192.0.2.99' };
    const refused = await viaWorker('/a2a', rpcInit(browser, forged), vars);
    expect(refused.status).toBe(429);
    expect(await codeOf(refused)).toBe('server.limit.rate');
    expect(sessions).toBe(2);
    const other = { 'cf-connecting-ip': '198.51.100.41' };
    expect((await viaWorker('/a2a', rpcInit(browser, other), vars)).status).toBe(200);
  });
});
