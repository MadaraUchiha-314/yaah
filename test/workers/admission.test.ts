import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

import type { AdmissionObject } from '../../src/workers/admission.ts';
import { admissionName } from '../../src/workers/admission.ts';

const limits = { maxRequestsPerMinute: 3, maxOpenTasksPerCaller: 2 };

function admission(address: string): DurableObjectStub<AdmissionObject> {
  return env.ADMISSION.get(env.ADMISSION.idFromName(admissionName(env.YAAH_STORE, address)));
}

describe('the admission object', () => {
  /**
   * Feature: Cloudflare Workers build — abuse case 4
   * Scenario: a flood is refused by client address
   *   Given the admission object of client address A, with a limit of 3 requests a minute
   *   When A makes a 4th request within the minute
   *   Then it is refused with 429 and the server build's rate-limit message
   *   And client address B is still admitted
   * Requirement: docs/specs/issue-14/requirements.md R6.6 (testing-plan T8, abuse 4)
   * The front-level half (429 before the session object is called; a forged
   * X-Forwarded-For ignored, as only CF-Connecting-IP names the object) is task 11's.
   */
  test('a flood is refused by client address', async () => {
    const flooder = admission('203.0.113.7');
    for (let request = 0; request < limits.maxRequestsPerMinute; request += 1) {
      // oxlint-disable-next-line no-await-in-loop -- requests are counted one after another
      expect(await flooder.admit({ createsTask: false, limits })).toEqual({ ok: true });
    }
    expect(await flooder.admit({ createsTask: false, limits })).toEqual({
      ok: false,
      status: 429,
      code: 'server.limit.rate',
      message: 'Too many requests. At most 3 per minute.',
    });
    expect(await admission('198.51.100.9').admit({ createsTask: false, limits })).toEqual({
      ok: true,
    });
  });

  /**
   * Scenario: too many open tasks are refused by client address
   *   Given client address A with 2 open tasks and a limit of 2
   *   When A sends a message that creates a task
   *   Then it is refused with 429 and the server build's open-tasks message
   *   And a message to an existing task is still admitted
   *   And once one of the tasks ends, a new task is admitted again
   * Requirement: docs/specs/issue-14/requirements.md R6.6
   */
  test('too many open tasks are refused by client address', async () => {
    const caller = admission('192.0.2.1');
    const roomy = { ...limits, maxRequestsPerMinute: 100 };
    await caller.taskOpened('t1', 'production:s1');
    await caller.taskOpened('t2', 'production:s1');
    await caller.taskOpened('t2', 'production:s1');
    expect(await caller.admit({ createsTask: true, limits: roomy })).toEqual({
      ok: false,
      status: 429,
      code: 'server.limit.open-tasks',
      message: 'This caller has 2 open tasks already. Complete or cancel one first.',
    });
    expect(await caller.admit({ createsTask: false, limits: roomy })).toEqual({ ok: true });
    await caller.taskEnded('t1');
    expect(await caller.admit({ createsTask: true, limits: roomy })).toEqual({ ok: true });
  });
});
