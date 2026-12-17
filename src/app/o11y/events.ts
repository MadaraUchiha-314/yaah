/**
 * The log records of harness events and of every step: what the o11y plugin writes, and
 * what the workers build's console logger writes too.
 *
 * No Node import here, and no OpenTelemetry: a step is traced only when the caller passes
 * a {@link StepTracer}. HTTP requests are the o11y plugin's own (they need Express).
 */
import type { Context } from 'cordis';

import type { StepCall } from '../../harness/core/step-middleware.ts';
import type { InboxItem } from '../../harness/core/types.ts';
import type { TriageOutcome } from '../inbox/triage.ts';
import type { Logger } from './logger.ts';
import type { StepFacts } from './steps.ts';
import { endFacts, logFacts, recordTypeOf, startFacts } from './steps.ts';

const TERMINAL: ReadonlySet<string> = new Set(['completed', 'canceled', 'failed']);

/** A started step span, as {@link observeStep} uses it. */
export interface StepSpan {
  readonly traceId: string | undefined;
  set(attributes: StepFacts): void;
  run<T>(body: () => T): T;
  end(error?: unknown): void;
}

/** Traces steps: the o11y plugin's, backed by OpenTelemetry. */
export interface StepTracer {
  start(call: StepCall, model: string, started: StepFacts): StepSpan;
  /** Called once a task reached a terminal state. */
  release(taskId: string): void;
  /** The trace id of `taskId`'s work, or of the running work. */
  traceId(taskId?: string): string | undefined;
}

const UNTRACED: StepSpan = {
  traceId: undefined,
  set: () => {},
  run: <T>(body: () => T): T => body(),
  end: () => {},
};

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one step, inside a span when there is a tracer, and writes its record when it ends. */
export async function observeStep<T>(
  ctx: Context,
  log: Logger,
  call: StepCall,
  next: () => Promise<T>,
  tracer?: StepTracer,
): Promise<T> {
  const task = ctx.taskRuntime.taskStore.get(call.taskId);
  const settings = await ctx.taskRuntime.tasks.load(call.taskId).catch(() => null);
  const model = settings?.llm ?? ctx.config.model.llm;
  const started = startFacts(call, model);
  const span = tracer?.start(call, model, started) ?? UNTRACED;
  const base = {
    taskId: call.taskId,
    contextId: task?.contextId,
    traceId: span.traceId,
    stepName: call.name,
    stepId: call.key,
  };
  const startedAt = performance.now();
  const elapsed = (): number => Math.round(performance.now() - startedAt);
  try {
    const output = await span.run(next);
    const ended = endFacts(call, output);
    span.set(ended);
    span.end();
    log.record(recordTypeOf(call), {
      ...base,
      ...logFacts({ ...started, ...ended }),
      durationMs: elapsed(),
      outcome: 'ok',
    });
    if (TERMINAL.has(String(ended['yaah.task.state']))) {
      tracer?.release(call.taskId);
    }
    return output;
  } catch (error) {
    span.end(error);
    log.record(
      recordTypeOf(call),
      {
        ...base,
        ...logFacts(started),
        durationMs: elapsed(),
        outcome: 'error',
        error: reasonOf(error),
      },
      'error',
    );
    throw error;
  }
}

/** Writes a record for each harness event: inbox, commands, stalls, heartbeat, failures. */
export function listenEvents(ctx: Context, log: Logger, tracer?: StepTracer): void {
  const traceId = (taskId?: string): string | undefined => tracer?.traceId(taskId);
  ctx.on('inbox/accepted', (item: InboxItem, contextId: string) => {
    log.record('inbox.accepted', {
      taskId: item.taskId,
      contextId,
      traceId: traceId(item.taskId),
      itemId: item.id,
      kind: item.payload.kind,
      interrupt: item.interrupt,
    });
  });
  ctx.on('inbox/discarded', (taskId: string, reason: string) => {
    log.record('inbox.discarded', { taskId, reason }, 'warn');
  });
  ctx.on('inbox/triaged', (taskId: string, itemId: string, outcome: TriageOutcome) => {
    const level = outcome.error === null ? 'info' : 'warn';
    log.record('harness.event', { event: 'inbox/triaged', taskId, itemId, ...outcome }, level);
  });
  ctx.on('system-one/unavailable', (id: string, variable: string) => {
    log.record('harness.event', { event: 'system-one/unavailable', id, variable }, 'debug');
  });
  ctx.on('command/invoked', (command: string) => {
    log.record('command.invoked', { command, traceId: traceId() });
  });
  ctx.on('command/executed', (command: string) => {
    log.record('command.executed', { command, traceId: traceId() });
  });
  ctx.on('command/failed', (command: string, error: unknown) => {
    log.record('command.failed', { command, error: reasonOf(error), traceId: traceId() }, 'error');
  });
  ctx.on('task/stalled', (taskId: string, idleMs: number) => {
    log.record('task.stalled', { taskId, idleMs }, 'warn');
  });
  ctx.on('heartbeat/tick', (_at: Date, redelivered: number) => {
    log.record('heartbeat.tick', { redelivered }, 'debug');
  });
  ctx.on('heartbeat/failed', (error: unknown) => {
    log.record('harness.event', { event: 'heartbeat/failed', error: reasonOf(error) }, 'error');
  });
  ctx.on('durable/run-error', (taskId: string, error: unknown) => {
    const event = { event: 'durable/run-error', taskId, error: reasonOf(error) };
    log.record('harness.event', event, 'error');
  });
}
