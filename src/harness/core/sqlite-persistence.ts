/**
 * The SQLite persistence backend: the default of the `cli` and `server` builds. One file
 * holds the five stores.
 */
import type { SqlitePersistence } from './sql-persistence.ts';
import { openSqlPersistence } from './sql-persistence.ts';
import { openDatabase } from './sqlite-driver.ts';

export type { SqlitePersistence } from './sql-persistence.ts';

/** Opens the backend at `file`, creating the file and its tables when missing. */
export function openSqlitePersistence(file: string): SqlitePersistence {
  return openSqlPersistence(openDatabase(file));
}
