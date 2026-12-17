import { describe, expect, test } from 'bun:test';

import { fakeObjectStorage } from '../../test/support/object-storage.ts';
import { openSqlPersistence } from '../harness/core/sql-persistence.ts';
import { transaction } from '../harness/core/sql.ts';
import { persistenceContract } from '../testing/persistence-contract.ts';
import { openObjectDatabase } from './do-sql.ts';

persistenceContract({ describe, expect, test }, () =>
  openSqlPersistence(openObjectDatabase(fakeObjectStorage())),
);

describe('object database', () => {
  test('run() reports the rows changed, and none for an INSERT OR IGNORE that skipped', () => {
    const database = openObjectDatabase(fakeObjectStorage());
    database.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
    const insert = database.prepare('INSERT OR IGNORE INTO t (id) VALUES (?)');
    expect(insert.run('a')).toEqual({ changes: 1 });
    expect(insert.run('a')).toEqual({ changes: 0 });
    expect(database.prepare('SELECT id FROM t').all()).toEqual([{ id: 'a' }]);
  });

  test('a failed transaction leaves nothing behind, and close() keeps the storage', () => {
    const storage = fakeObjectStorage();
    // The object refuses SQL transaction statements: transaction() must use transactionSync.
    expect(() => storage.sql.exec('BEGIN')).toThrow();
    const database = openObjectDatabase(storage);
    database.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
    expect(() =>
      transaction(database, () => {
        database.prepare('INSERT INTO t (id) VALUES (?)').run('a');
        throw new Error('halfway');
      }),
    ).toThrow('halfway');
    expect(
      transaction(database, () => database.prepare('INSERT INTO t (id) VALUES (?)').run('b')),
    ).toEqual({
      changes: 1,
    });
    database.close();
    expect(database.prepare('SELECT id FROM t').all()).toEqual([{ id: 'b' }]);
  });
});
