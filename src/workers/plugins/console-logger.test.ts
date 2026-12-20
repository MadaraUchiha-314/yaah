import { afterEach, describe, expect, test } from 'bun:test';
import { Context } from 'cordis';

import type { StepCall, StepMiddleware } from '../../harness/core/step-middleware.ts';
import { defaultConfig } from '../../kernel/config.ts';
import { REDACTED, Redactor } from '../../kernel/redactor.ts';
import * as consoleLogger from './console-logger.ts';

const KEY = 'sk-request-key-0123456789';

// Swapped by hand: `spyOn` is bun-only, and this file also runs under vitest (test:node).
const originalLog = console.log;
afterEach(() => {
  console.log = originalLog;
});

/** A task runtime with only what the console logger reads: one task, and the middlewares. */
function fakeRuntime(middlewares: Set<StepMiddleware>): object {
  return {
    taskStore: { get: () => ({ contextId: 'c1' }) },
    tasks: { load: () => Promise.resolve({ llm: 'scripted/m' }) },
    addStepMiddleware: (middleware: StepMiddleware): (() => void) => {
      middlewares.add(middleware);
      return (): void => {
        middlewares.delete(middleware);
      };
    },
  };
}

/** Runs `call` through every middleware, `next` innermost. */
function runStep<T>(
  middlewares: Set<StepMiddleware>,
  call: StepCall,
  next: () => Promise<T>,
): Promise<T> {
  let inner = next;
  for (const middleware of middlewares) {
    const wrapped = inner;
    inner = (): Promise<T> => middleware(call, wrapped);
  }
  return inner();
}

const toolCall: StepCall = {
  name: 'tool.invoke',
  taskId: 't1',
  key: 't1/0/tool',
  input: { call: { id: 'call-1', name: 'search', args: {} } },
};

async function started(level: 'info' | 'warn'): Promise<{
  ctx: Context;
  lines: string[];
  middlewares: Set<StepMiddleware>;
  dispose: () => Promise<unknown>;
}> {
  const lines: string[] = [];
  const middlewares = new Set<StepMiddleware>();
  console.log = (line: string): void => {
    lines.push(line);
  };
  const config = defaultConfig();
  const ctx = new Context();
  ctx.provide('config', { ...config, o11y: { ...config.o11y, logLevel: level } });
  ctx.provide('redactor', new Redactor([KEY]));
  ctx.provide('taskRuntime', fakeRuntime(middlewares));
  const fiber = await ctx.use(consoleLogger);
  return { ctx, lines, middlewares, dispose: () => fiber.dispose() };
}

describe('console logger', () => {
  test('runs on Workers and in a browser', () => {
    expect(consoleLogger.runtime).toEqual(['browser', 'workers']);
  });

  test('a registered key in a log line or error is redacted', async () => {
    const { ctx, lines } = await started('info');
    const error = new Error(`provider said: bad key ${KEY}`);
    ctx.log.record('llm.invoked', { note: `key=${KEY}` });
    ctx.log.record('harness.event', { error: error.message }, 'error');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).not.toContain(KEY);
      expect(line).toContain(REDACTED);
      expect(line.endsWith('\n')).toBe(false);
    }
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({ level: 'error', type: 'harness.event' });
  });

  test('writes at the configured level only', async () => {
    const { ctx, lines } = await started('warn');
    ctx.log.record('llm.invoked');
    ctx.log.record('task.stalled', {}, 'warn');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ type: 'task.stalled' });
  });

  test('a step writes a structured line at the configured level', async () => {
    const { lines, middlewares, dispose } = await started('info');
    expect(await runStep(middlewares, toolCall, () => Promise.resolve({ ok: true }))).toEqual({
      ok: true,
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'info',
      type: 'tool.invoked',
      taskId: 't1',
      contextId: 'c1',
      stepName: 'tool.invoke',
      toolName: 'search',
      toolOk: true,
      outcome: 'ok',
    });
    await dispose();
    expect(middlewares.size).toBe(0);
  });

  test('a failed step writes an error line with the key redacted', async () => {
    const { lines, middlewares } = await started('warn');
    const failing = (): Promise<never> => Promise.reject(new Error(`rejected ${KEY}`));
    expect(await runStep(middlewares, toolCall, failing).catch(String)).toContain(KEY);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(KEY);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'error',
      type: 'tool.invoked',
      outcome: 'error',
      error: `rejected ${REDACTED}`,
    });
  });

  test('harness events write their records, keys redacted', async () => {
    const { ctx, lines } = await started('info');
    const item = {
      id: 'i1',
      taskId: 't1',
      receivedAt: '2026-01-01T00:00:00.000Z',
      interrupt: false,
      payload: { kind: 'message', parts: [] },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a minimal inbox item
    ctx.emit('inbox/accepted', item as never, 'c1');
    ctx.emit('inbox/discarded', 't1', 'full');
    ctx.emit('inbox/triaged', 't1', 'i1', {
      model: 's1',
      interrupt: false,
      probability: null,
      error: null,
    });
    ctx.emit('system-one/unavailable', 's1', 'S1_KEY');
    ctx.emit('command/invoked', 'help', '');
    ctx.emit('command/executed', 'help');
    ctx.emit('command/failed', 'help', new Error(`bad ${KEY}`));
    ctx.emit('task/stalled', 't1', 1000);
    ctx.emit('heartbeat/tick', new Date(), 0);
    ctx.emit('heartbeat/failed', 'down');
    ctx.emit('durable/run-error', 't1', new Error(`provider said ${KEY}`));
    const records = lines.map((line: string): unknown => JSON.parse(line));
    expect(records).toMatchObject(
      [
        'inbox.accepted',
        'inbox.discarded',
        'harness.event',
        'command.invoked',
        'command.executed',
        'command.failed',
        'task.stalled',
        'harness.event',
        'harness.event',
      ].map((type: string) => ({ type })),
    );
    expect(records.at(-1)).toMatchObject({
      level: 'error',
      event: 'durable/run-error',
      error: `provider said ${REDACTED}`,
    });
    expect(lines.join('\n')).not.toContain(KEY);
  });
});
