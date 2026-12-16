/**
 * The console logger: provides the `log` service with the o11y plugin's structured
 * records, written to the console, where Workers Logs (or the browser's devtools) collect
 * them. It stands in for the Node-only o11y plugin; it traces nothing.
 *
 * Every line passes through the harness's redactor, so the request keys the harness was
 * given as credentials (registered with it for the harness's lifetime by
 * `createBrowserHarness`) never reach a log.
 */
import type { Context } from 'cordis';

import { Logger } from '../../app/o11y/logger.ts';

export const name = 'console-logger';
/** Runs wherever there is a console and no file system to log to. */
export const runtime: readonly string[] = ['browser', 'workers'];
export const inject: readonly string[] = ['config', 'redactor'];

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
  ctx.effect(() => ctx.provide('log', logger));
}
