/**
 * The rules a user's settings meet on the workers build, on top of the configuration
 * schema. One module, read by the Worker and by the web chat's settings screen, so both
 * refuse the same keys.
 *
 * The applicability and URL rules read the parsed TOML document (snake_case keys, as
 * written), because a key the user did not write must not be refused for its default.
 */
import type { YaahConfig } from '../kernel/config-types.ts';
import type { Credentials } from '../kernel/credentials.ts';
import { t } from '../kernel/strings.ts';

/** A setting that cannot apply on Workers. */
export const NOT_ON_WORKERS = 'config.not-on-workers';
/** A URL that is not `https:`, or is the Worker's own origin. */
export const URL_REFUSED = 'config.url-refused';

/** One key the workers build refuses. */
export interface SettingsIssue {
  /** The dotted, snake_case key at fault, as written in the file. */
  readonly key: string;
  readonly code: typeof NOT_ON_WORKERS | typeof URL_REFUSED;
  readonly message: string;
}

/** The two limits that protect the operator from callers. */
export type OperatorLimits = Pick<
  YaahConfig['limits'],
  'maxOpenTasksPerCaller' | 'maxRequestsPerMinute'
>;

type Table = Readonly<Record<string, unknown>>;

function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function table(value: unknown): Table {
  return isTable(value) ? value : {};
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The keys present in `raw` that cannot apply on Workers. */
function notOnWorkers(raw: Table): string[] {
  const durable = table(raw['durable']);
  const o11y = table(raw['o11y']);
  const keys = [
    raw['composition'] !== undefined && raw['composition'] !== 'workers' ? 'composition' : null,
    durable['mode'] !== undefined && durable['mode'] !== 'none' ? 'durable.mode' : null,
    durable['temporal'] === undefined ? null : 'durable.temporal',
    raw['data_dir'] === undefined ? null : 'data_dir',
    ...['log_file', 'otlp_endpoint', 'langfuse'].map((key: string) =>
      o11y[key] === undefined ? null : `o11y.${key}`,
    ),
    table(raw['skills'])['paths'] === undefined ? null : 'skills.paths',
    raw['plugins'] === undefined ? null : 'plugins',
    ...Object.keys(table(raw['server']))
      .filter((key: string) => key !== 'allowed_origins')
      .map((key: string) => `server.${key}`),
    ...list(table(raw['mcp'])['servers']).map((server: unknown, index: number) => {
      const { command, transport } = table(server);
      if (command !== undefined) {
        return `mcp.servers.${index}.command`;
      }
      return transport === 'stdio' ? `mcp.servers.${index}.transport` : null;
    }),
    ...list(raw['overrides']).map((override: unknown, index: number) =>
      table(override)['name'] === undefined ? null : `overrides.${index}.name`,
    ),
  ];
  return keys.filter((key: string | null): key is string => key !== null);
}

/** Every URL setting present in `raw`, by key. */
function urlSettings(raw: Table): [string, unknown][] {
  const providers = table(raw['providers']);
  const settings: [string, unknown][] = [
    ['providers.openai.base_url', table(providers['openai'])['base_url']],
    ...list(providers['compatible']).map((provider: unknown, index: number): [string, unknown] => [
      `providers.compatible.${index}.base_url`,
      table(provider)['base_url'],
    ]),
    ...list(table(raw['mcp'])['servers']).map(
      (server: unknown, index: number): [string, unknown] => [
        `mcp.servers.${index}.url`,
        table(server)['url'],
      ],
    ),
    ...list(raw['agents']).map((agent: unknown, index: number): [string, unknown] => [
      `agents.${index}.card_url`,
      table(agent)['card_url'],
    ]),
  ];
  return settings.filter(([, value]: [string, unknown]) => value !== undefined);
}

/** Whether the harness on a Worker at `ownOrigin` may call `url`: `https:` and not itself. */
export function isAllowedUrl(url: string, ownOrigin: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  const parsed = new URL(url);
  return parsed.protocol === 'https:' && parsed.origin !== new URL(ownOrigin).origin;
}

/**
 * Every key of a schema-valid TOML document that the workers build refuses, in file order
 * of the rules. Empty when the settings may run on a Worker at `ownOrigin`.
 */
export function workersIssues(raw: unknown, ownOrigin: string): SettingsIssue[] {
  const doc = table(raw);
  const refusedUrls = urlSettings(doc).filter(
    ([, value]: [string, unknown]) => typeof value !== 'string' || !isAllowedUrl(value, ownOrigin),
  );
  return [
    ...notOnWorkers(doc).map((key: string): SettingsIssue => ({
      key,
      code: NOT_ON_WORKERS,
      message: t('error.config.not-on-workers', { key }),
    })),
    ...refusedUrls.map(([key]: [string, unknown]): SettingsIssue => ({
      key,
      code: URL_REFUSED,
      message: t('error.config.url-refused', { key }),
    })),
  ];
}

/** `config` with the operator's limits applied: a user may lower them, never raise them. */
export function withOperatorLimits(config: YaahConfig, operator: OperatorLimits): YaahConfig {
  const { limits } = config;
  return {
    ...config,
    limits: {
      ...limits,
      maxOpenTasksPerCaller: Math.min(limits.maxOpenTasksPerCaller, operator.maxOpenTasksPerCaller),
      maxRequestsPerMinute: Math.min(limits.maxRequestsPerMinute, operator.maxRequestsPerMinute),
    },
  };
}

/** Adds every variable name `value` holds under a `…Env` key (`apiKeyEnv` and the rest). */
function collectEnvNames(value: unknown, names: Set<string>): Set<string> {
  if (typeof value !== 'object' || value === null) {
    return names;
  }
  // Arrays too: `providers.compatible` is a list of tables.
  for (const [key, item] of Object.entries(value)) {
    if (key.endsWith('Env') && typeof item === 'string') {
      names.add(item);
    } else {
      collectEnvNames(item, names);
    }
  }
  return names;
}

/** The credentials `config` refers to; any other name is dropped. */
export function credentialsFor(config: YaahConfig, credentials: Credentials): Credentials {
  const names = collectEnvNames(config, new Set());
  return Object.fromEntries(
    Object.entries(credentials).filter(([name]: [string, string]) => names.has(name)),
  );
}
