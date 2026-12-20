/**
 * The `SqlDatabase` the stores are written against, over a Durable Object's SQLite
 * storage (`ctx.storage`). The object's SQL API refuses `BEGIN` and `COMMIT`, so a
 * transaction is the storage's synchronous one.
 */
import type { SqlDatabase, SqlStatement, SqlValue } from '../harness/core/sql.ts';

/**
 * The part of a Durable Object's storage used here: structurally `DurableObjectStorage`,
 * so this module type-checks without the Workers types.
 */
export interface ObjectStorage {
  readonly sql: {
    exec(query: string, ...bindings: SqlValue[]): { toArray(): unknown[] };
  };
  transactionSync<T>(body: () => T): T;
}

/** The object's database as a {@link SqlDatabase}. Closing it does nothing: the object owns it. */
export function openObjectDatabase(storage: ObjectStorage): SqlDatabase {
  return {
    exec: (query: string): void => {
      storage.sql.exec(query).toArray();
    },
    prepare: (query: string): SqlStatement => ({
      // Returns `{ changes }`, as the native drivers do. The cursor's `rowsWritten` is not
      // it: it counts a write an `INSERT OR IGNORE` skipped.
      run: (...params: SqlValue[]): unknown => {
        storage.sql.exec(query, ...params).toArray();
        return storage.sql.exec('SELECT changes() AS changes').toArray()[0];
      },
      all: (...params: SqlValue[]): unknown[] => storage.sql.exec(query, ...params).toArray(),
    }),
    close: (): void => undefined,
    transaction: <T>(body: () => T): T => storage.transactionSync(body),
  };
}
