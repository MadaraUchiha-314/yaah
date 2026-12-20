# Capability: The workers build

> yaah as one Cloudflare Worker, deployed from the dashboard, with each user's settings and keys kept in their browser.

## What it is

`bun run build:worker` builds the web chat and the harness into one Cloudflare Worker that serves both on one origin. Each user configures yaah in the web chat; the browser sends the configuration and keys with every API request, in headers, and the Worker never stores them. Tasks live in a Durable Object per browser and survive a Worker restart. The design is in [the architecture](../architecture/workers.md).

## Current behaviour

- The repository root SHALL carry `wrangler.jsonc`, so Cloudflare's **Create → Connect GitHub** flow builds and deploys a working Worker with no build setting changed and no secret set. `npx wrangler deploy` and `npx wrangler preview` do the same from a terminal.
- IF the `workers.yml` composition names a plugin that needs Node or Bun THEN `build:worker` SHALL fail before deploying, naming the entry and the module.
- A Preview SHALL keep its tasks apart from production's: `YAAH_STORE` (`production`, or `preview` in Previews) prefixes every object name.
- The Worker SHALL serve the web chat at `/` and the A2A API at `/a2a`, `/a2a/rest` and `/.well-known/agent-card.json`, with the server build's request and response bodies and Server-Sent Events streaming.
- WHEN a card request carries no settings headers THEN the Worker SHALL answer with the card of the checked-in defaults, every model-provider entry disabled, naming the Worker's own origin.
- Each request SHALL run on the harness of the caller's session object, started with that request's configuration and keys. WHEN no request is open and no turn runs THEN the harness and its keys SHALL be dropped from memory.
- Tasks SHALL be kept in the session object's SQLite storage with the server build's schema. WHEN a session object restarts mid-turn THEN the next request from that browser SHALL resume the task.
- A browser SHALL reach only its own tasks. `tasks/get`, `tasks/cancel` and `/?attach` with another browser's task id answer as if the task does not exist.
- The Worker SHALL refuse every configuration setting that cannot apply on Workers, naming the key with `config.not-on-workers` (see [the list](#settings-a-worker-refuses)), and every URL setting that is not `https:` or is the Worker's own origin with `config.url-refused`.
- The harness SHALL call out only through the guarded fetch: `https:` URLs that are not the Worker's own origin, every redirect hop checked again, at most 5 redirects.
- No credential SHALL be stored in Cloudflare: not in object storage, task history, the agent card or a log. Workers invocation logs are off.
- The web chat SHALL be served with a strict Content-Security-Policy (written by `build:worker` to the assets' `_headers` file): scripts and styles from its own origin only, no inline code or `eval`, connections only to its own Worker, no framing. Images and media also allow `data:`, `blob:` and `https:`. This guards the keys the browser keeps in `localStorage` against injected scripts.

### Settings headers

| Header               | Holds                                                 | Required                        | Cap    |
| -------------------- | ----------------------------------------------------- | ------------------------------- | ------ |
| `X-Yaah-Browser`     | the browser key: 256 random bits, base64url           | yes, on `/a2a*`                 | 64 B   |
| `X-Yaah-Config`      | the user's `config.toml`, base64url                   | no: the defaults                | 32 KiB |
| `X-Yaah-Credentials` | a JSON object of secret name to text value, base64url | no                              | 8 KiB  |
| `Authorization`      | `Bearer <token>`                                      | when `YAAH_ACCESS_TOKEN` is set | —      |

Credential names the configuration does not refer to (through `api_key_env` and the other `*_env` keys) are dropped.

### Operator settings

All optional; the defaults are in `wrangler.jsonc`.

| Setting                          | Kind     | Default                |
| -------------------------------- | -------- | ---------------------- |
| `YAAH_ACCESS_TOKEN`              | secret   | unset: the API is open |
| `YAAH_ALLOWED_ORIGINS`           | variable | unset                  |
| `YAAH_MAX_REQUESTS_PER_MINUTE`   | variable | `120`                  |
| `YAAH_MAX_OPEN_TASKS_PER_CALLER` | variable | `20`                   |
| `YAAH_STORE`                     | variable | `production`           |

### Settings a Worker refuses

Each is refused with `config.not-on-workers`, naming the key. The web chat's settings screen reads the same list (`src/workers/settings-rules.ts`).

- `composition`, other than `"workers"`
- `durable.mode`, other than `"none"`, and `[durable.temporal]`
- `data_dir`, `o11y.log_file`, `skills.paths`, `plugins`: they name files or directories
- `o11y.otlp_endpoint`, `[o11y.langfuse]`: the Worker logs to the console only
- every `[server]` key except `allowed_origins`
- a stdio MCP server (`command`, or `transport = "stdio"`)
- an `[[overrides]]` entry with `name`: an override may reconfigure or disable an entry, not load a module

The URL rule covers `providers.openai.base_url`, `providers.compatible[].base_url`, `mcp.servers[].url` and `agents[].card_url`.

## Design

- [Architecture — the workers build](../architecture/workers.md)
- [design.md](../specs/issue-14/design.md), [requirements.md](../specs/issue-14/requirements.md)
- `src/workers/`, `src/compositions/workers.yml`, `scripts/build-worker.ts`, `wrangler.jsonc`
- Known gaps: whether a turn fits the Free plan's CPU limit is not yet measured; no tracing, only console logs.

## History

| Work item | What changed | Links                                                                                                                                                                |
| --------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| issue-14  | Introduced.  | [spec](../specs/issue-14/), [decision-013](../decisions/decision-013.md), [decision-014](../decisions/decision-014.md), [decision-015](../decisions/decision-015.md) |
