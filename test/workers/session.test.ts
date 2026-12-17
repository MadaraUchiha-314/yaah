import { abortAllDurableObjects, runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';

import type { SessionObject } from '../../src/workers/session.ts';
import type { TaskView } from './support.ts';
import {
  KEY,
  LLM_ORIGIN,
  ORIGIN,
  SCRIPTED_CONFIG,
  chatReply,
  getTask,
  headersOf,
  message,
  outbound,
  resultOf,
  rpc,
  scriptedBrowser,
  sentTaskId,
  sessionOf,
  sleep,
  sse,
  taskIdIn,
  until,
  waitForTask,
} from './support.ts';

const resting = (task: TaskView): boolean => task.status.state !== 'TASK_STATE_WORKING';

/** Sends a message and waits for its task to rest; returns the task. */
async function settledTask(
  browser: ReturnType<typeof scriptedBrowser>,
  text: string,
): Promise<TaskView> {
  const result = await resultOf(await rpc(browser, 'SendMessage', { message: message(text) }));
  return waitForTask(browser, sentTaskId(result), resting);
}

describe('the session object', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: a message streams a reply through the Worker
   *   Given a browser whose settings name the scripted model provider and its key
   *   When it sends SendStreamingMessage to its session object
   *   Then the answer is a Server-Sent Events stream holding the model's reply
   *   And the model was called on its https origin with the browser's key
   * Requirement: docs/specs/issue-14/requirements.md R2.1, R2.3, R2.4, R2.5
   */
  test('a message streams a reply through the Worker', async () => {
    const browser = scriptedBrowser();
    const response = await rpc(browser, 'SendStreamingMessage', { message: message('hi') });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const body = await response.text();
    expect(body).toContain('Hello from the scripted model.');
    expect(outbound.calls[0]?.url).toBe(`${LLM_ORIGIN}/v1/chat/completions`);
    expect(outbound.calls[0]?.authorization).toBe(`Bearer ${KEY}`);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: the card lists the Worker's own origin
   *   Given a browser with settings
   *   When it asks its session object for the agent card
   *   Then the card's interfaces are on the Worker's public origin
   * Requirement: docs/specs/issue-14/requirements.md R2.2
   */
  test("the card lists the Worker's own origin", async () => {
    const browser = scriptedBrowser();
    const response = await sessionOf(browser).fetch(`${ORIGIN}/.well-known/agent-card.json`, {
      headers: headersOf(browser),
    });
    expect(response.status).toBe(200);
    const card: { supportedInterfaces: { url: string }[] } = await response.json();
    expect(card.supportedInterfaces.length).toBeGreaterThan(0);
    for (const entry of card.supportedInterfaces) {
      expect(entry.url.startsWith(`${ORIGIN}/a2a`)).toBe(true);
    }
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a task survives the session object being restarted
   *   Given a task that got its reply
   *   When the session object is torn down
   *   And the browser asks for the task again
   *   Then the task, its state and its reply are still there
   * Requirement: docs/specs/issue-14/requirements.md R3.1, R3.2, R3.3
   */
  test('a task survives the session object being restarted', async () => {
    const browser = scriptedBrowser();
    const before = await settledTask(browser, 'remember me');
    // Every instance goes; only storage stays.
    await abortAllDurableObjects();
    const after = await getTask(browser, before.id);
    expect(after.status.state).toBe(before.status.state);
    expect(JSON.stringify(after)).toContain('Hello from the scripted model.');
    expect(JSON.stringify(after)).toContain('remember me');
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: an interrupted turn resumes on the next request
   *   Given a turn waiting on the model, whose caller went away
   *   When the session object is torn down mid-turn
   *   And the browser's next request wakes it
   *   Then the turn runs again and the task gets the model's reply
   * Requirement: docs/specs/issue-14/requirements.md R3.4
   */
  test('an interrupted turn resumes on the next request', async () => {
    const browser = scriptedBrowser();
    // The first model call never answers.
    outbound.script = () =>
      new Promise<Response>(() => {
        // Never settles.
      });
    const response = await rpc(browser, 'SendStreamingMessage', { message: message('slow') });
    const reader = response.body?.getReader();
    const first: ReadableStreamReadResult<Uint8Array> | undefined = await reader?.read();
    const id = taskIdIn(new TextDecoder().decode(first?.value));
    await until(() => outbound.calls.length > 0);
    await reader?.cancel();
    // Aborted, not evicted: eviction waits for the turn, which never ends by itself.
    await abortAllDurableObjects();
    outbound.script = () => sse(chatReply('Resumed after the restart.'));
    const task = await waitForTask(browser, id, resting);
    expect(JSON.stringify(task)).toContain('Resumed after the restart.');
    expect(outbound.calls).toHaveLength(2);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: two requests for one task run one after the other
   *   Given a task whose turn is waiting on the model
   *   When a second message for that task arrives meanwhile
   *   Then both requests are answered without error
   *   And the model is never called for that task twice at the same time
   *   And the task ends holding both messages
   * Requirement: docs/specs/issue-14/requirements.md R3.5
   */
  test('two requests for one task run one after the other', async () => {
    const browser = scriptedBrowser();
    let running = 0;
    let most = 0;
    outbound.script = async () => {
      running += 1;
      most = Math.max(most, running);
      await sleep(100);
      running -= 1;
      return sse(chatReply('One at a time.'));
    };
    const first = rpc(browser, 'SendMessage', { message: message('first') });
    await until(() => most > 0);
    const id = taskIdIn(await (await rpc(browser, 'ListTasks', {})).text());
    const second = rpc(browser, 'SendMessage', { message: message('second', id) });
    const answers = await Promise.all((await Promise.all([first, second])).map((r) => r.text()));
    for (const answer of answers) {
      expect(answer).not.toContain('"error"');
    }
    const task = await waitForTask(browser, id, resting);
    expect(JSON.stringify(task)).toContain('first');
    expect(JSON.stringify(task)).toContain('second');
    expect(most).toBe(1);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a missing provider key is reported by name
   *   Given settings whose model's key is not among the browser's keys
   *   When the browser sends a message
   *   Then the answer is 400 config.credential, naming the setting that names the key
   *   And a key name that matches one of the Worker's own variables is not read from them
   * Requirement: docs/specs/issue-14/requirements.md R2.5, R2.6, R6.1
   */
  test('a missing provider key is reported by name', async () => {
    for (const keyName of ['SCRIPTED_KEY', 'YAAH_STORE']) {
      const browser = scriptedBrowser({
        config: SCRIPTED_CONFIG.replace('SCRIPTED_KEY', keyName),
        credentials: {},
      });
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const response = await rpc(browser, 'SendMessage', { message: message('hi') });
      expect(response.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const body: { code: string; message: string } = await response.json();
      expect(body.code).toBe('config.credential');
      expect(body.message).toContain('providers.compatible[0].api_key_env');
      expect(body.message).toContain(keyName);
    }
    expect(outbound.calls).toHaveLength(0);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: a setting not on Workers is refused by name
   *   Given settings holding `data_dir`, and settings the schema refuses
   *   When the browser sends a message
   *   Then each is answered 400 with its code, naming the key, and nothing is started
   * Requirement: docs/specs/issue-14/requirements.md R5.3, R5.6
   */
  test('a setting not on Workers is refused by name', async () => {
    const cases = [
      { config: 'data_dir = "/var/yaah"', code: 'config.not-on-workers', key: 'data_dir' },
      {
        config: '[limits]\nmax_iterations = "many"',
        code: 'config.invalid',
        key: 'limits.max_iterations',
      },
    ];
    for (const { config, code, key } of cases) {
      // Before the scripted provider's tables, so a top-level key stays top-level.
      const browser = scriptedBrowser({ config: `${config}\n${SCRIPTED_CONFIG}` });
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const response = await rpc(browser, 'SendMessage', { message: message('hi') });
      expect(response.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- one browser after the other
      const body: { code: string; message: string } = await response.json();
      expect(body.code).toBe(code);
      expect(body.message).toContain(key);
      expect(Object.keys(body)).toEqual(['code', 'message']);
    }
    expect(outbound.calls).toHaveLength(0);
  });

  /**
   * Feature: Cloudflare Workers build
   * Scenario: the harness and its keys are dropped when idle
   *   Given a browser whose turn has ended
   *   When no request is open and no turn runs
   *   Then the session object holds no harness, and so no key
   *   And the next request starts it again and finds the task
   * Requirement: docs/specs/issue-14/requirements.md R5.5
   */
  test('the harness and its keys are dropped when idle', async () => {
    const browser = scriptedBrowser();
    const task = await settledTask(browser, 'hi');
    const running = (): Promise<boolean> =>
      runInDurableObject(sessionOf(browser), (instance: SessionObject) => instance.harnessRunning);
    // oxlint-disable-next-line no-await-in-loop -- polling
    for (let attempt = 0; attempt < 200 && (await running()); attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling
      await sleep(5);
    }
    expect(await running()).toBe(false);
    expect((await getTask(browser, task.id)).id).toBe(task.id);
  });
});
