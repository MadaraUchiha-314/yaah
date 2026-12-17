import { describe, expect, test } from 'vitest';

import type { TaskView } from '../support.ts';
import {
  KEY,
  consoleLines,
  message,
  resultOf,
  rpc,
  scriptedBrowser,
  sentTaskId,
  waitForTask,
} from '../support.ts';

const resting = (task: TaskView): boolean => task.status.state !== 'TASK_STATE_WORKING';

describe('the session object logs', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: a turn writes structured log lines without the key
   *   Given a browser whose key is the fixture value sk-test-issue14
   *   When a full turn runs through the session object
   *   Then the console received structured JSON lines, one for each step at least
   *   And none of them holds the key
   * Requirement: docs/specs/issue-14/requirements.md R7.1, R7.2
   */
  test('a turn writes structured log lines without the key', async () => {
    const browser = scriptedBrowser();
    const sent = await resultOf(await rpc(browser, 'SendMessage', { message: message('hi') }));
    const id = sentTaskId(sent);
    await waitForTask(browser, id, resting);
    const records = consoleLines
      .filter((line: string) => line.startsWith('{'))
      .map((line: string): unknown => JSON.parse(line));
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      // The logger's record: time, level and type first, then its fields.
      const keys = typeof record === 'object' && record !== null ? Object.keys(record) : [];
      expect(keys.slice(0, 3)).toEqual(['time', 'level', 'type']);
    }
    expect(records).toContainEqual(expect.objectContaining({ type: 'llm.invoked', taskId: id }));
    expect(consoleLines.join('\n')).not.toContain(KEY);
  });
});
