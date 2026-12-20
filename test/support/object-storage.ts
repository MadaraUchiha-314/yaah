/**
 * A fake Durable Object storage over the runtime's own SQLite driver (`bun:sqlite` or
 * `node:sqlite`), with the object's rules: `sql.exec` refuses `BEGIN` and `COMMIT`, runs a
 * multi-statement script when given no bindings, and a transaction is `transactionSync`.
 */
import { openDatabase } from '../../src/harness/core/sqlite-driver.ts';
import type { SqlValue } from '../../src/harness/core/sql.ts';
import type { ObjectStorage } from '../../src/workers/do-sql.ts';

const REFUSED = /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/iu;

/** A fresh in-memory object storage. */
export function fakeObjectStorage(): ObjectStorage {
  const database = openDatabase(':memory:');
  let depth = 0;
  return {
    sql: {
      exec: (query: string, ...bindings: SqlValue[]): { toArray(): unknown[] } => {
        if (REFUSED.test(query)) {
          throw new Error('use transactionSync() instead of SQL transaction statements');
        }
        // A script (the schema) runs whole; one statement runs prepared, as the object's does.
        if (bindings.length === 0 && /;\s*\S/u.test(query)) {
          database.exec(query);
          return { toArray: () => [] };
        }
        const rows = database.prepare(query).all(...bindings);
        return { toArray: () => rows };
      },
    },
    transactionSync: <T>(body: () => T): T => {
      depth += 1;
      const name = `tx${String(depth)}`;
      database.exec(`SAVEPOINT ${name}`);
      try {
        const result = body();
        database.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        database.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      } finally {
        depth -= 1;
      }
    },
  };
}
