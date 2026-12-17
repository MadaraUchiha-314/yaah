/**
 * The admission object: one per client address, named by {@link admissionName}. It holds
 * the per-caller counters the server build keeps in process memory (`limitGuard` in
 * `src/app/api-server/guards.ts`), because one Worker isolate does not see another's
 * traffic. Its SQLite storage keeps request times and open task ids, each with the
 * session object that holds it; never task content.
 */
import { DurableObject } from 'cloudflare:workers';

import { t } from '../kernel/strings.ts';
import type { Env } from './worker.ts';

const MINUTE_MS = 60_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS open_tasks (task_id TEXT PRIMARY KEY, session TEXT NOT NULL);
`;

/**
 * The name of the admission object for `address` (the `CF-Connecting-IP` value). The
 * store prefix keeps a Preview's counters apart from production's.
 */
export function admissionName(store: string, address: string): string {
  return `${store}:ip:${address}`;
}

/** What the front asks: the request, and the limits that apply to it. */
export interface AdmitRequest {
  /** A message without a task id, which opens a task. */
  readonly createsTask: boolean;
  /** `min(operator, user)`, worked out by the front (`withOperatorLimits` in `settings-rules.ts`). */
  readonly limits: {
    readonly maxRequestsPerMinute: number;
    readonly maxOpenTasksPerCaller: number;
  };
}

/** The answer: admitted, or refused with the server build's 429 limit message. */
export type Admitted =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 429; readonly code: string; readonly message: string };

/** Refused with the server build's message, under its string key. */
const refuse = (code: string, limit: number): Admitted => ({
  ok: false,
  status: 429,
  code,
  message: t(code, { limit }),
});

/** One per client address: counts its requests in the last minute and its open tasks. */
export class AdmissionObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(SCHEMA);
  }

  /**
   * Counts a request against the per-minute limit and, for one that opens a task, checks
   * the open tasks. Only an admitted request is counted, as in the server build.
   */
  admit(request: AdmitRequest): Admitted {
    const { sql } = this.ctx.storage;
    const { maxRequestsPerMinute, maxOpenTasksPerCaller } = request.limits;
    const now = Date.now();
    sql.exec('DELETE FROM requests WHERE at <= ?', now - MINUTE_MS);
    const recent = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM requests').one().n;
    if (recent >= maxRequestsPerMinute) {
      return refuse('server.limit.rate', maxRequestsPerMinute);
    }
    if (request.createsTask) {
      const open = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM open_tasks').one().n;
      // shortcut: no slot is held between admission and the task's creation, so concurrent
      // creating requests can pass the same count; the per-minute limit still bounds them.
      if (open >= maxOpenTasksPerCaller) {
        return refuse('server.limit.open-tasks', maxOpenTasksPerCaller);
      }
    }
    sql.exec('INSERT INTO requests (at) VALUES (?)', now);
    return { ok: true };
  }

  /** Records that `taskId`, held by the session object `sessionName`, is open. */
  taskOpened(taskId: string, sessionName: string): void {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO open_tasks (task_id, session) VALUES (?, ?)',
      taskId,
      sessionName,
    );
  }

  /** Records that `taskId` ended: completed, failed, cancelled or rejected. */
  taskEnded(taskId: string): void {
    this.ctx.storage.sql.exec('DELETE FROM open_tasks WHERE task_id = ?', taskId);
  }
}
