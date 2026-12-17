import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

import { openSqlPersistence } from '../../src/harness/core/sql-persistence.ts';
import { transaction } from '../../src/harness/core/sql.ts';
import { openObjectDatabase } from '../../src/workers/do-sql.ts';
import type { ContractApi } from '../../src/testing/contract-api.ts';
import { persistenceContract } from '../../src/testing/persistence-contract.ts';

/** The storage of the session object the running test is inside. */
let storage: DurableObjectStorage | undefined;

/** Runs `body` inside a fresh session object, so each test starts on an empty database. */
async function inSessionObject(body: () => void | Promise<void>): Promise<void> {
  const stub = env.SESSIONS.get(env.SESSIONS.newUniqueId());
  await runInDurableObject(stub, async (_instance, state) => {
    storage = state.storage;
    try {
      await body();
    } finally {
      storage = undefined;
    }
  });
}

// Vitest's `describe` returns its collector; the contract wants a void function.
const api: ContractApi = {
  describe: (name, body) => {
    describe(name, body);
  },
  expect,
  test: (name, body, timeoutMs) => {
    test(name, () => inSessionObject(body), timeoutMs);
  },
};

function open(): ReturnType<typeof openSqlPersistence> {
  if (storage === undefined) {
    throw new Error('a store was opened outside a session object');
  }
  return openSqlPersistence(openObjectDatabase(storage));
}

/**
 * Feature: Cloudflare Workers build
 * Scenario: the persistence contract holds on the Durable Object SQL adapter
 *   Given a session object's SQLite storage behind the SqlDatabase adapter
 *   When the persistence contract suite runs against the five stores opened on it
 *   Then every case passes as it does on the server build's SQLite
 * Requirement: docs/specs/issue-14/requirements.md R3.1 (testing-plan T3(b))
 */
persistenceContract(api, open);

describe('the Durable Object SQL adapter', () => {
  test('a failed transaction leaves nothing behind', async () => {
    await inSessionObject(async () => {
      const backend = open();
      expect(() =>
        transaction(backend.database, () => {
          backend.database.prepare("INSERT INTO plans (task_id, plan) VALUES ('t1', '{}')").run();
          throw new Error('halfway');
        }),
      ).toThrow('halfway');
      expect(await backend.plan.load('t1')).toBeUndefined();
    });
  });

  test('what one opening wrote is there for the next', async () => {
    await inSessionObject(async () => {
      await open().journal.record('t1/0/a/', { done: true });
      expect((await open().journal.get('t1/0/a/'))?.result).toEqual({ done: true });
    });
  });
});
