import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';

import type { TaskView } from '../support.ts';
import {
  KEY,
  LLM_ORIGIN,
  ORIGIN,
  SCRIPTED_CONFIG,
  consoleLines,
  headersOf,
  message,
  outbound,
  resultOf,
  rpc,
  scriptedBrowser,
  sentTaskId,
  sessionOf,
  waitForTask,
} from '../support.ts';

const resting = (task: TaskView): boolean => task.status.state !== 'TASK_STATE_WORKING';

/** Every row of every table of the object's SQLite database, as text. */
function dumpDatabase(storage: DurableObjectStorage): string {
  const tables = storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .toArray()
    .map((row: { name: string }) => row.name)
    // Cloudflare's own tables are not readable from the object.
    .filter((name: string) => !name.startsWith('_cf_') && !name.startsWith('sqlite_'));
  return JSON.stringify(
    tables.map((name: string) => [name, storage.sql.exec(`SELECT * FROM "${name}"`).toArray()]),
  );
}

describe('the session object keeps keys and URLs in bounds', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: a key never reaches storage or logs
   *   Given a browser whose key is the fixture value sk-test-issue14
   *   When a full turn runs, and the card is read
   *   Then the key reached the model provider
   *   And the object's whole SQLite database, the card and every console line lack it
   * Requirement: docs/specs/issue-14/requirements.md R6.2, R6.3, R7.2 (abuse case 1)
   */
  test('a key never reaches storage or logs', async () => {
    const browser = scriptedBrowser();
    const sent = await resultOf(await rpc(browser, 'SendMessage', { message: message('hi') }));
    const id = sentTaskId(sent);
    await waitForTask(browser, id, resting);
    const card = await (
      await sessionOf(browser).fetch(`${ORIGIN}/.well-known/agent-card.json`, {
        headers: headersOf(browser),
      })
    ).text();
    expect(outbound.calls[0]?.authorization).toBe(`Bearer ${KEY}`);
    const database = await runInDurableObject(sessionOf(browser), (_instance, state) =>
      dumpDatabase(state.storage),
    );
    expect(database).toContain(id);
    expect(database).not.toContain(KEY);
    expect(card).not.toContain(KEY);
    expect(consoleLines.join('\n')).not.toContain(KEY);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a key echoed in a provider error is redacted
   *   Given a model provider that refuses the key and echoes it in its error
   *   When the browser sends a message
   *   Then the task fails, and neither the answers nor the console lines hold the key
   * Requirement: docs/specs/issue-14/requirements.md R6.3, R7.2 (abuse case 7)
   */
  test('a key echoed in a provider error is redacted', async () => {
    outbound.script = () =>
      Response.json(
        { error: { message: `Incorrect API key provided: ${KEY}`, type: 'invalid_request_error' } },
        { status: 401 },
      );
    const browser = scriptedBrowser();
    const answer = await rpc(browser, 'SendMessage', { message: message('hi') });
    const text = await answer.clone().text();
    const id = sentTaskId(await resultOf(answer));
    const task = await waitForTask(browser, id, resting);
    expect(task.status.state).toBe('TASK_STATE_FAILED');
    expect(outbound.calls.length).toBeGreaterThan(0);
    expect(text).not.toContain(KEY);
    expect(JSON.stringify(task)).not.toContain(KEY);
    expect(consoleLines.join('\n')).not.toContain(KEY);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a plain-http, self-origin or redirecting URL is refused
   *   Given settings whose provider URL is http:, or the Worker's own origin
   *   When the browser sends a message
   *   Then the answer is 400 config.url-refused naming the key, and no call is made
   *   Given an https provider that redirects to http:
   *   When the browser sends a message
   *   Then the task fails and the http: address is never called
   * Requirement: docs/specs/issue-14/requirements.md R6.7 (abuse case 3)
   */
  test('a plain-http, self-origin or redirecting URL is refused', async () => {
    for (const url of ['http://llm.test/v1', `${ORIGIN}/v1`]) {
      const browser = scriptedBrowser({ config: SCRIPTED_CONFIG.replace(`${LLM_ORIGIN}/v1`, url) });
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const response = await rpc(browser, 'SendMessage', { message: message('hi') });
      expect(response.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const body: { code: string; message: string } = await response.json();
      expect(body.code).toBe('config.url-refused');
      expect(body.message).toContain('providers.compatible.0.base_url');
    }
    expect(outbound.calls).toHaveLength(0);

    outbound.script = () =>
      new Response(null, {
        status: 307,
        headers: { location: 'http://llm.test/v1/chat/completions' },
      });
    // One attempt: the refusal is not retried with backoff.
    const browser = scriptedBrowser({
      config: `${SCRIPTED_CONFIG}\n[durable.retry]\nmaximum_attempts = 1\n`,
    });
    const sent = await resultOf(await rpc(browser, 'SendMessage', { message: message('hi') }));
    const task = await waitForTask(browser, sentTaskId(sent), resting);
    expect(task.status.state).toBe('TASK_STATE_FAILED');
    expect(outbound.calls.length).toBeGreaterThan(0);
    expect(outbound.calls.every((call) => call.url.startsWith(`${LLM_ORIGIN}/`))).toBe(true);
  });
});
