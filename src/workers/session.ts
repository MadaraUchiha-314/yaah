/**
 * The session object: one per browser key, named by `objectName` (`headers.ts`). It runs
 * the yaah harness on the browser build's path (`createBrowserHarness`) with the workers
 * composition, the caller's configuration and the caller's keys, and keeps tasks in its own
 * SQLite storage.
 *
 * - Settings arrive with every request, in headers, and are checked every time: schema,
 *   then the workers rules (`settings-rules.ts`).
 * - One harness per settings digest. A request with other settings waits for running
 *   turns to end, then the harness restarts with them.
 * - When no request is open and no turn runs, the harness is disposed, and the keys with
 *   it. The next request starts it again; recovery picks open tasks up.
 * - Every outbound call goes through the guarded fetch. The keys reach nothing but the
 *   harness's memory: not storage, not the card, not the admission object, not a log.
 */
import type { AgentCard } from '@a2a-js/sdk';
import type { Context } from 'cordis';
import { DurableObject } from 'cloudflare:workers';
import { parse as parseToml } from 'smol-toml';
import { composition } from 'yaah-workers-composition';

// The services' declarations: the harness's `ctx.a2a`, `ctx.taskRuntime` and what they need.
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- for the module augmentation alone
import type {} from '../app/api-server/index.ts';
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- for the module augmentation alone
import type {} from '../app/durable/index.ts';
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- for the module augmentation alone
import type {} from '../harness/core/start.ts';
import { ConnectedCaller } from '../app/api-server/caller.ts';
import { fromA2aState } from '../app/api-server/convert.ts';
import type { BrowserEntry } from '../browser/harness.ts';
import { createBrowserHarness } from '../browser/harness.ts';
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers -- for the module augmentation alone
import type {} from '../app/runtime.ts';
import type { Harness } from '../kernel/bootstrap.ts';
import type { YaahConfig } from '../kernel/config-types.ts';
import { parseConfig } from '../kernel/config.ts';
import type { Credentials } from '../kernel/credentials.ts';
import { ConfigError, PluginLoadError, YaahError } from '../kernel/errors.ts';
import { Redactor } from '../kernel/redactor.ts';
import type { AdmissionObject } from './admission.ts';
import { admissionName } from './admission.ts';
import { DEFAULT_CARD_CONFIG, operatorLimits } from './front.ts';
import { guardedFetch } from './guarded-fetch.ts';
import { HeaderError, objectName, readSettingsHeaders, settingsDigest } from './headers.ts';
import { a2aFetchHandler } from './http-adapter.ts';
import { whenSent } from './http-adapter-wire.ts';
import { credentialsFor, withOperatorLimits, workersIssues } from './settings-rules.ts';
import type { Env } from './worker.ts';

const CONFIG_FILE = 'config.toml';
const CARD_PATH = '/.well-known/agent-card.json';
/** The entries that call out, each given the guarded fetch as its `fetch` option. */
const OUTBOUND = new Set([
  'llm-openai',
  'llm-anthropic',
  'llm-openai-compatible',
  'system-one-openai',
  'speech-openai-stt',
  'tool-image-openai',
  'tools-mcp',
  'a2a-agents',
]);

/** A request's checked settings. Memory only. */
interface Settings {
  readonly config: YaahConfig;
  readonly credentials: Credentials;
  /** The settings digest, with the origin: a harness serves one public origin. */
  readonly key: string;
}

/** The harness of one settings key; `harness` is set once it is up. */
interface Running {
  readonly key: string;
  readonly started: Promise<Harness>;
  harness?: Harness;
}

/** A plain JSON error: a code and a message, never a stack or a header value. */
function refusal(error: unknown, redactor: Redactor): Response {
  const reason =
    error instanceof PluginLoadError && error.cause instanceof YaahError ? error.cause : error;
  if (!(reason instanceof YaahError)) {
    return Response.json({ code: 'internal', message: 'internal error' }, { status: 500 });
  }
  let status = 500;
  if (reason instanceof HeaderError) {
    ({ status } = reason);
  } else if (reason instanceof ConfigError) {
    status = 400;
  }
  return Response.json(
    { code: reason.code, message: redactor.redactString(reason.message) },
    { status },
  );
}

/**
 * Checks a request's configuration and keys.
 *
 * @throws ConfigError the schema's `config.*` errors, `config.not-on-workers` and
 *   `config.url-refused`, each naming its key.
 */
async function checkSettings(
  configText: string | undefined,
  given: Credentials,
  origin: string,
  env: Env,
): Promise<Settings> {
  const text = configText ?? '';
  const parsed = parseConfig(text, CONFIG_FILE);
  const [issue] = workersIssues(parseToml(text), origin);
  if (issue !== undefined) {
    throw new ConfigError(issue.code, issue.message, CONFIG_FILE, issue.key);
  }
  const config = withOperatorLimits(parsed, operatorLimits(env));
  const credentials = credentialsFor(config, given);
  return {
    config,
    credentials,
    key: `${origin} ${await settingsDigest(configText, credentials)}`,
  };
}

/**
 * `entry` with `extra` merged into its configuration when it starts. Done in `apply`, not
 * on the entry's config, because an override's config replaces the entry's and must not
 * drop these.
 */
function withConfig(entry: BrowserEntry, extra: Readonly<Record<string, unknown>>): BrowserEntry {
  const { plugin } = entry;
  return {
    ...entry,
    plugin: {
      ...plugin,
      apply: (ctx: Context, config: unknown): unknown =>
        plugin.apply(ctx, {
          ...(typeof config === 'object' && config !== null ? config : {}),
          ...extra,
        }),
    },
  };
}

/** One per browser key: runs that browser's harness and holds its tasks. */
export class SessionObject extends DurableObject<Env> {
  #running: Running | null = null;
  /** The disposal in progress, which a new harness waits for. */
  #closing: Promise<void> = Promise.resolve();
  /** Requests being served, streams included. */
  #open = 0;
  /** Requests waiting for the running turns to end before the settings change. */
  #turnWaiters: (() => void)[] = [];
  /** Open tasks reported to an admission object, with that object's client address. */
  readonly #reported = new Map<string, string>();
  /** The client address and the object name of the latest request. */
  #caller: { address: string | null; session: string } = { address: null, session: '' };

  override async fetch(request: Request): Promise<Response> {
    this.#open += 1;
    let closed = false;
    const close = (): void => {
      if (!closed) {
        closed = true;
        this.#open -= 1;
        void this.#settle();
      }
    };
    let redactor = new Redactor();
    try {
      const headers = readSettingsHeaders(request.headers);
      redactor = new Redactor(Object.values(headers.credentials));
      const url = new URL(request.url);
      const settings = await checkSettings(
        headers.configText,
        headers.credentials,
        url.origin,
        this.env,
      );
      this.#caller = {
        // The front forwards `CF-Connecting-IP` only after checking it.
        address: request.headers.get('cf-connecting-ip'),
        session: await objectName(this.env.YAAH_STORE, headers.browserKey),
      };
      const { ctx } = await this.#harnessFor(settings, url.origin);
      if (url.pathname === CARD_PATH) {
        close();
        return Response.json(ctx.a2a.cardFor(url.origin));
      }
      // The caller's connection closing, as `connectedCaller` reports it on the server build.
      const gone = new AbortController();
      const serve = a2aFetchHandler({
        requestHandler: ctx.a2a.handlerFor(url.origin),
        userBuilder: () => Promise.resolve(new ConnectedCaller(gone.signal)),
      });
      return whenSent(await serve(request), () => {
        gone.abort();
        close();
      });
    } catch (error) {
      close();
      return refusal(error, redactor);
    }
  }

  /** Whether a harness, and the keys it holds, is in memory (R5.5). */
  get harnessRunning(): boolean {
    return this.#running !== null;
  }

  /**
   * The agent card for a caller without settings: the checked-in defaults with every
   * model-provider entry disabled, on the Worker's public `origin`. The front calls it on
   * an object of its own, which no browser key names.
   */
  async defaultCard(origin: string): Promise<AgentCard> {
    this.#open += 1;
    try {
      const settings = await checkSettings(DEFAULT_CARD_CONFIG, {}, origin, this.env);
      const { ctx } = await this.#harnessFor(settings, origin);
      return ctx.a2a.cardFor(origin);
    } finally {
      this.#open -= 1;
      void this.#settle();
    }
  }

  /** The harness for `settings`: the running one, or a new one once the old has gone. */
  async #harnessFor(settings: Settings, origin: string): Promise<Harness> {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the previous harness to go
      await this.#closing;
      const running = this.#running;
      if (running === null) {
        return this.#start(settings, origin);
      }
      if (running.key === settings.key) {
        return running.started;
      }
      // oxlint-disable-next-line no-await-in-loop -- other settings wait for the turns
      await this.#turnsEnded();
      if (this.#running === running) {
        this.#closing = this.#dispose(running);
      }
    }
  }

  #start(settings: Settings, origin: string): Promise<Harness> {
    const { storage } = this.ctx;
    const fetch = guardedFetch(origin, (input, init) => globalThis.fetch(input, init));
    const objectStorage: BrowserEntry = {
      id: 'object-storage',
      name: 'session object storage',
      plugin: {
        apply: (ctx: Context): void => {
          ctx.effect(() => ctx.provide('objectStorage', storage));
        },
      },
    };
    const entries = composition.entries.map((entry: BrowserEntry) => {
      if (OUTBOUND.has(entry.id)) {
        return withConfig(entry, { fetch });
      }
      return entry.id === 'harness-target' ? withConfig(entry, { baseUrl: origin }) : entry;
    });
    const started = createBrowserHarness({
      composition: { ...composition, entries: [objectStorage, ...entries] },
      config: settings.config,
      credentials: settings.credentials,
      setup: (ctx: Context): void => {
        // A turn's end is a step's end: look then whether the harness can go.
        ctx.taskRuntime.addStepMiddleware(async <T>(_call: unknown, next: () => Promise<T>) => {
          try {
            return await next();
          } finally {
            setTimeout(() => void this.#settle(), 0);
          }
        });
      },
    });
    const running: Running = { key: settings.key, started };
    this.#running = running;
    started.then(
      (harness: Harness) => {
        running.harness = harness;
        return harness;
      },
      () => {
        if (this.#running === running) {
          this.#running = null;
        }
        return null;
      },
    );
    return started;
  }

  /** Whether a turn of the running harness is in progress. */
  #busy(): boolean {
    const harness = this.#running?.harness;
    return (
      harness !== undefined &&
      harness.ctx.taskRuntime.taskStore
        .open()
        .some((task) => fromA2aState(task.status?.state) === 'working')
    );
  }

  #turnsEnded(): Promise<void> {
    if (!this.#busy()) {
      return Promise.resolve();
    }
    return new Promise((resolve: () => void) => {
      this.#turnWaiters.push(resolve);
    });
  }

  /** After a request or a step: reports tasks, then lets the harness go if nothing runs. */
  async #settle(): Promise<void> {
    const running = this.#running;
    if (running?.harness === undefined) {
      return;
    }
    await this.#report(running.harness);
    if (this.#busy()) {
      return;
    }
    for (const resolve of this.#turnWaiters.splice(0)) {
      resolve();
    }
    if (this.#open === 0 && this.#running === running) {
      this.#closing = this.#dispose(running);
    }
  }

  async #dispose(running: Running): Promise<void> {
    this.#running = null;
    try {
      await (await running.started).dispose();
    } catch {
      // A harness that never started has nothing to dispose.
    }
  }

  /**
   * Tells the admission objects which tasks opened and which ended: ids and this object's
   * name only, never task content.
   */
  async #report(harness: Harness): Promise<void> {
    const open = new Set(harness.ctx.taskRuntime.taskStore.open().map((task) => task.id));
    const { address, session } = this.#caller;
    const admission = (at: string): DurableObjectStub<AdmissionObject> =>
      this.env.ADMISSION.get(this.env.ADMISSION.idFromName(admissionName(this.env.YAAH_STORE, at)));
    try {
      for (const taskId of open) {
        if (!this.#reported.has(taskId) && address !== null) {
          this.#reported.set(taskId, address);
          // oxlint-disable-next-line no-await-in-loop -- few tasks, reported in order
          await admission(address).taskOpened(taskId, session);
        }
      }
      for (const [taskId, at] of this.#reported) {
        if (!open.has(taskId)) {
          this.#reported.delete(taskId);
          // oxlint-disable-next-line no-await-in-loop -- few tasks, reported in order
          await admission(at).taskEnded(taskId);
        }
      }
    } catch {
      // An admission object out of reach keeps a stale count, which errs toward refusing.
    }
  }
}
