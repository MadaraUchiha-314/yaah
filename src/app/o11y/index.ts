/**
 * The observability plugin: structured logs and OpenTelemetry traces of everything a
 * task does. Provides the `log` and `tracing` services (cordis keeps the name `logger` for itself).
 *
 * It only listens — to requests, to the inbox, to every step, to commands — so removing
 * it from a composition changes nothing but what is recorded.
 */
import { SpanKind } from '@opentelemetry/api';
import type { Context } from 'cordis';
import type { Request, Response } from 'express';

import type { StepCall } from '../../harness/core/step-middleware.ts';
import type { InboxItem } from '../../harness/core/types.ts';
// For the heartbeat's events, which this plugin logs.
import type { Heartbeat } from '../heartbeat/index.ts';
import { addTraceparentSource } from '../../kernel/trace-context.ts';
import { spanExporter } from './exporter.ts';
import { Logger } from './logger.ts';
import { fileWriter, stderrWriter } from './writers.ts';
import type { StepTracer } from './events.ts';
import { listenEvents, observeStep } from './events.ts';
import type { StepFacts } from './steps.ts';
import { spanNameOf } from './steps.ts';
import type { OpenSpan } from './tracing.ts';
import { Tracing } from './tracing.ts';

declare module 'cordis' {
  interface Context {
    /** Writes structured log records. */
    log: Logger;
    /** The heartbeat, when the composition has one; its events are logged here. */
    heartbeat: Heartbeat;
    /** Starts spans and knows the trace of the running work. */
    tracing: Tracing;
  }
}

export const name = 'o11y';
/** The runtimes this plugin runs on: it writes a log file and tracks requests with `node:async_hooks`, so a browser build refuses it. */
export const runtime: readonly string[] = ['node'];
export const inject: readonly string[] = ['config', 'redactor', 'taskRuntime'];

function header(request: Request, key: string): string | undefined {
  const value = request.headers[key];
  return typeof value === 'string' ? value : undefined;
}

/** Traces and logs one HTTP request; the rest of the request runs inside its span. */
function onRequest(ctx: Context, request: Request, response: Response, next: () => void): true {
  const span = ctx.tracing.startRequest(header(request, 'traceparent'), {
    name: `${request.method} ${request.path}`,
    kind: SpanKind.SERVER,
    attributes: { 'http.request.method': request.method, 'url.path': request.path },
  });
  ctx.log.record(
    'request.received',
    { traceId: span.traceId, method: request.method, path: request.path },
    'debug',
  );
  response.once('close', () => {
    span.set({ 'http.response.status_code': response.statusCode });
    span.end();
  });
  span.run(next);
  return true;
}

/** The o11y plugin's step tracer: each step in an OpenTelemetry span. */
function stepTracer(tracing: Tracing): StepTracer {
  return {
    start: (call: StepCall, model: string, started: StepFacts): OpenSpan =>
      tracing.startStep(call.taskId, {
        name: spanNameOf(call, model),
        kind: call.name === 'llm.invoke' ? SpanKind.CLIENT : SpanKind.INTERNAL,
        attributes: { ...started, 'yaah.task.id': call.taskId, 'yaah.step.key': call.key },
      }),
    release: (taskId: string): void => {
      tracing.releaseTask(taskId);
    },
    traceId: (taskId?: string): string | undefined => tracing.traceId(taskId),
  };
}

/** Starts logging and tracing. */
export function apply(ctx: Context): void {
  const { o11y } = ctx.config;
  const logger = new Logger({
    level: o11y.logLevel,
    redactor: ctx.redactor,
    write: o11y.logFile === undefined ? stderrWriter : fileWriter(o11y.logFile),
  });
  const tracing = new Tracing({
    redactor: ctx.redactor,
    exporter: spanExporter(o11y, ctx.redactor),
  });
  const tracer = stepTracer(tracing);
  ctx.effect(() => {
    const releaseLogger = ctx.provide('log', logger);
    const releaseTracing = ctx.provide('tracing', tracing);
    const removeSource = addTraceparentSource(() => tracing.traceparent());
    const removeMiddleware = ctx.taskRuntime.addStepMiddleware(
      <T>(call: StepCall, next: () => Promise<T>): Promise<T> =>
        observeStep(ctx, logger, call, next, tracer),
    );
    return async (): Promise<void> => {
      removeMiddleware();
      removeSource();
      releaseTracing();
      releaseLogger();
      await tracing.shutdown();
    };
  });
  ctx.on('http/request', (request: Request, response: Response, next: () => void) =>
    onRequest(ctx, request, response, next),
  );
  // Before the shared listener, so its `inbox.accepted` record has the task's trace id.
  ctx.on('inbox/accepted', (item: InboxItem) => {
    tracing.bindTask(item.taskId);
  });
  listenEvents(ctx, logger, tracer);
}
