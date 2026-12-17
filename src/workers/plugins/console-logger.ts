/**
 * The console logger: provides the `log` service and writes the o11y plugin's structured
 * records — every step, tool call and harness event, with its errors — to the console,
 * where Workers Logs (or the browser's devtools) collect them. It stands in for the
 * Node-only o11y plugin; it traces nothing.
 *
 * Every line passes through the harness's redactor, so the request keys the harness was
 * given as credentials (registered with it for the harness's lifetime by
 * `createBrowserHarness`) never reach a log.
 */
import type { Context } from 'cordis';

import type { StepCall } from '../../harness/core/step-middleware.ts';
import { listenEvents, observeStep } from '../../app/o11y/events.ts';
import { Logger } from '../../app/o11y/logger.ts';

export const name = 'console-logger';
/** Runs wherever there is a console and no file system to log to. */
export const runtime: readonly string[] = ['browser', 'workers'];
export const inject: readonly string[] = ['config', 'redactor', 'taskRuntime'];

/** Starts logging to the console at the configured level. */
export function apply(ctx: Context): void {
  const logger = new Logger({
    level: ctx.config.o11y.logLevel,
    redactor: ctx.redactor,
    write: (line: string): void => {
      // oxlint-disable-next-line no-console -- the console is this logger's destination
      console.log(line.trimEnd());
    },
  });
  ctx.effect(() => {
    const releaseLogger = ctx.provide('log', logger);
    const removeMiddleware = ctx.taskRuntime.addStepMiddleware(
      <T>(call: StepCall, next: () => Promise<T>): Promise<T> =>
        observeStep(ctx, logger, call, next),
    );
    return (): void => {
      removeMiddleware();
      releaseLogger();
    };
  });
  listenEvents(ctx, logger);
}
