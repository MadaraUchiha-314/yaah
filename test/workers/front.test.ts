import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

import type { Browser } from './support.ts';
import {
  ADDRESS,
  ORIGIN,
  frontRpc,
  headersOf,
  message,
  resultOf,
  scriptedBrowser,
  sentTaskId,
  viaWorker,
} from './support.ts';

const CARD = '/.well-known/agent-card.json';

/** The error of a JSON-RPC answer, or undefined. */
async function errorOf(response: Response): Promise<unknown> {
  const body: { error?: unknown } = await response.json();
  return body.error;
}

/** Sends a message through the front; returns its task id. */
async function sendThroughFront(browser: Browser): Promise<string> {
  return sentTaskId(
    await resultOf(await frontRpc(browser, 'SendMessage', { message: message('hi') })),
  );
}

describe('the Worker front', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: the card lists the Worker's own origin
   *   Given the Worker on its public origin
   *   When a client asks for the agent card without settings headers, and a browser asks
   *     with its settings headers
   *   Then both cards are valid and every interface is on the Worker's public origin
   * Requirement: docs/specs/issue-14/requirements.md R2.2
   */
  test("the card lists the Worker's own origin", async () => {
    const plain = await viaWorker(CARD, { headers: { 'cf-connecting-ip': ADDRESS } });
    const withSettings = await viaWorker(CARD, { headers: headersOf(scriptedBrowser()) });
    for (const response of [plain, withSettings]) {
      expect(response.status).toBe(200);
      // oxlint-disable-next-line no-await-in-loop -- two answers, read in turn
      const card: { name: string; supportedInterfaces: { url: string }[] } = await response.json();
      expect(card.name.length).toBeGreaterThan(0);
      expect(card.supportedInterfaces.length).toBeGreaterThan(0);
      for (const entry of card.supportedInterfaces) {
        expect(entry.url.startsWith(`${ORIGIN}/a2a`)).toBe(true);
      }
    }
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: two browsers cannot see each other's tasks
   *   Given browser A with a task, sent through the front
   *   When browser B asks for that task and lists its own
   *   Then B is told the task does not exist and lists none
   *   And A still reads its task
   * Requirement: docs/specs/issue-14/requirements.md R6.5, R4.4
   */
  test("two browsers cannot see each other's tasks", async () => {
    const a = scriptedBrowser();
    const b = scriptedBrowser();
    const id = await sendThroughFront(a);
    expect(await errorOf(await frontRpc(b, 'GetTask', { id }))).toBeDefined();
    const listed = await resultOf(await frontRpc(b, 'ListTasks', {}));
    expect(JSON.stringify(listed)).not.toContain(id);
    const own = await resultOf(await frontRpc(a, 'GetTask', { id }));
    expect(own['id']).toBe(id);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: the access token is enforced only when set
   *   Given a Worker without YAAH_ACCESS_TOKEN
   *   Then the card is served with no Authorization header
   *   Given a Worker with YAAH_ACCESS_TOKEN set
   *   Then the card without the token is refused with 401 auth.token
   *   And the card and /a2a with the token are served
   * Requirement: docs/specs/issue-14/requirements.md R6.4
   */
  test('the access token is enforced only when set', async () => {
    const headers = { 'cf-connecting-ip': ADDRESS };
    const token = { YAAH_ACCESS_TOKEN: 'operator-token' };
    expect((await viaWorker(CARD, { headers })).status).toBe(200);
    const refused = await viaWorker(CARD, { headers }, token);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ code: 'auth.token' });
    const authorized = { ...headers, authorization: 'Bearer operator-token' };
    expect((await viaWorker(CARD, { headers: authorized }, token)).status).toBe(200);
    const browser = scriptedBrowser();
    const rpc = await viaWorker(
      '/a2a',
      {
        method: 'POST',
        headers: { ...headersOf(browser), authorization: 'Bearer operator-token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks', params: {} }),
      },
      token,
    );
    expect(rpc.status).toBe(200);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: preview and production stores do not meet
   *   Given a browser with a task in the production store
   *   When the same browser key asks for it on a Worker whose YAAH_STORE is "preview"
   *   Then the task does not exist there
   *   And production still has it
   * Requirement: docs/specs/issue-14/requirements.md R1.5
   */
  test('preview and production stores do not meet', async () => {
    const browser = scriptedBrowser();
    const id = await sendThroughFront(browser);
    const preview = { YAAH_STORE: 'preview' };
    expect(await errorOf(await frontRpc(browser, 'GetTask', { id }, preview))).toBeDefined();
    const production = await resultOf(await frontRpc(browser, 'GetTask', { id }));
    expect(production['id']).toBe(id);
  });
});

describe('operator limits', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: a mistyped operator limit keeps the default limit
   *   Given the Worker variables set a limit to a value that is not a positive number
   *   When the front reads the operator's limits
   *   Then each such limit is the checked-in default, never no limit at all
   * Requirement: docs/specs/issue-14/requirements.md R6.6
   */
  test('a mistyped operator limit keeps the default limit', async () => {
    const { operatorLimits } = await import('../../src/workers/front.ts');
    const { defaultConfig } = await import('../../src/kernel/config.ts');
    const { limits } = defaultConfig();
    const read = operatorLimits({
      ...env,
      YAAH_MAX_OPEN_TASKS_PER_CALLER: 'twenty',
      YAAH_MAX_REQUESTS_PER_MINUTE: '0',
    });
    expect(read).toEqual({
      maxOpenTasksPerCaller: limits.maxOpenTasksPerCaller,
      maxRequestsPerMinute: limits.maxRequestsPerMinute,
    });
    expect(
      operatorLimits({
        ...env,
        YAAH_MAX_OPEN_TASKS_PER_CALLER: '3',
        YAAH_MAX_REQUESTS_PER_MINUTE: '7',
      }),
    ).toEqual({ maxOpenTasksPerCaller: 3, maxRequestsPerMinute: 7 });
  });
});
