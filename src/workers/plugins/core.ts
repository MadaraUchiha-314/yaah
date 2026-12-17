/**
 * The workers build's core plugin: the same persistence service and built-in tools as the
 * Node plugin, with the five stores on the session object's own SQLite storage. The
 * session object provides that storage as the `objectStorage` service before the harness
 * starts; `data_dir` has no effect.
 */
import type { Context } from 'cordis';

import { openSqlPersistence } from '../../harness/core/sql-persistence.ts';
import { startCore } from '../../harness/core/start.ts';
import type { ObjectStorage } from '../do-sql.ts';
import { openObjectDatabase } from '../do-sql.ts';

declare module 'cordis' {
  interface Context {
    /** The storage of the Durable Object the harness runs in. */
    objectStorage: ObjectStorage;
  }
}

export const name = 'core';
export const runtime: readonly string[] = ['workers'];
export const inject: readonly string[] = ['entities', 'config', 'objectStorage'];

/** Starts the core on the object's SQLite storage. */
export function apply(ctx: Context): void {
  const service = openSqlPersistence(openObjectDatabase(ctx.objectStorage));
  // Closing is a no-op: the storage outlives the harness, and the object owns it.
  startCore(ctx, { service, close: () => undefined });
}
