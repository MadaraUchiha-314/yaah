# The workers build

The workers build runs yaah as one Cloudflare Worker: a stateless **front**, one
**session object** (a Durable Object) per browser, and one **admission object** per
client address. The browser sends the user's settings and keys with every request, so
Cloudflare stores no key; the session object runs the same harness the browser build
runs and keeps tasks in its own SQLite storage. The full design, with its reasoning, is
[`docs/specs/issue-14/design.md`](../specs/issue-14/design.md).

```mermaid
flowchart LR
  B["Browser<br/>web chat · settings · keys · browser key"]
  subgraph W["Worker 'yaah' (one origin)"]
    AS["Assets<br/>the web chat"]
    F["Front<br/>origin · token · client address · caps"]
    A[("Admission object<br/>one per client address")]
    S[("Session object<br/>one per browser key<br/>harness + SQLite")]
  end
  P["Providers, MCP servers,<br/>sub-agents the user chose"]
  B -- "GET /" --> AS
  B -- "/a2a* + settings headers" --> F
  F -- "admit" --> A
  F -- "forward" --> S
  S -- "task opened / ended" --> A
  S -- "guarded fetch: https, not itself" --> P
```

## The front

Every path outside the API is served from the assets binding. `/a2a`, `/a2a/*` and
`/.well-known/*` reach the front first (`run_worker_first`), which checks, in order:

1. the `Origin`: the Worker's own, or one in `YAAH_ALLOWED_ORIGINS`;
2. the access token, when the secret `YAAH_ACCESS_TOKEN` is set, compared over SHA-256
   digests in constant time;
3. the client address, from `CF-Connecting-IP` only (`X-Forwarded-For` is ignored);
4. the settings headers and their size caps; the browser key is required on `/a2a*`;
5. the body size, part count and part size.

Then it asks the admission object of the client address to admit the request. If that
object cannot be reached, the request is refused with 503, never let through. Last, the
front drops `Authorization`, so the harness never sees the token, and forwards the
request to the caller's session object. The front holds no state. It is the server
build's guard chain over the Fetch API and reuses its rule functions
(`src/app/api-server/guards.ts`).

## Settings travel in headers

| Header               | Holds                                            | Cap    |
| -------------------- | ------------------------------------------------ | ------ |
| `X-Yaah-Browser`     | the browser key: 256 random bits, base64url      | 64 B   |
| `X-Yaah-Config`      | the user's `config.toml`, base64url              | 32 KiB |
| `X-Yaah-Credentials` | a JSON object of secret name to value, base64url | 8 KiB  |

A header over its cap, or one that does not decode, is refused rather than ignored.
Settings in headers never reach storage, because the A2A message metadata, which is
written to task history, does not carry them
([decision-014](../decisions/decision-014.md)).

## The session object

The session object is named `<YAAH_STORE>:<SHA-256 of the browser key>`. One object
holds every task of one browser, so a task-id-only call such as `tasks/get` finds its
task, and another browser's task is not there to find
([decision-013](../decisions/decision-013.md)). An object handles one event at a time,
so two requests for one task run one after the other.

On each request it checks the settings: the configuration schema, then the workers
rules (`src/workers/settings-rules.ts`), then every URL in them. It then starts the
harness on the browser build's path (`createBrowserHarness`) with the `workers.yml`
composition, which is `browser.yml` with three entries changed:

- `core` keeps the five stores (conversation, state, plans, inbox, journal) on the
  object's SQLite, with the server build's schema.
- `harness-target` serves the Worker's public origin, so the agent card names it.
- `o11y` is a console logger in place of the Node-only o11y plugin.

The harness is kept while the object is busy, for one settings digest: a hash of the
configuration and keys, held in memory only. A request with other settings waits for
the running turns to end, then the harness restarts with them. When no request is open
and no turn runs, the harness is disposed and the keys go with it. The next request
starts it again, and the existing recovery resumes any task a restart interrupted.

A caller without settings headers gets the card of the checked-in defaults, with every
model-provider entry disabled. It comes from an object named `<YAAH_STORE>:card`, a
name no browser key produces.

## The admission object

The admission object is named `<YAAH_STORE>:ip:<CF-Connecting-IP>`. It keeps the
per-caller counters the server build keeps in process memory, because one Worker
isolate does not see another's traffic: the requests of the last minute, and the ids of
the open tasks with the session object holding each. It holds no task content. The
session object reports each task opening and ending.

The limits it applies are `min(operator, user)`: a user's configuration can lower
`max_requests_per_minute` and `max_open_tasks_per_caller`, never raise the operator's
`YAAH_MAX_*` values ([decision-015](../decisions/decision-015.md)). A count that a lost
report left stale errs toward refusing.

## Storage

| Where                       | Holds                                                          |
| --------------------------- | -------------------------------------------------------------- |
| Session object SQLite       | the five stores of that browser's tasks; never a key           |
| Admission object SQLite     | request times and open task ids per client address; no content |
| Browser `localStorage`      | the configuration, the keys (two entries) and the browser key  |
| Browser `sessionStorage`    | the access token                                               |
| Worker variables and secret | the operator's settings only                                   |

`YAAH_STORE` prefixes every object name, and Previews set it to `preview`, so a Preview
never opens a production object.

## Outbound calls

Every call the harness makes (model providers, MCP servers, A2A sub-agents) goes
through the guarded fetch. It allows only `https:` URLs whose origin is not the
Worker's own, and it follows redirects itself so every hop is checked again, up to 5.
On a redirect that leaves the origin it drops `Authorization`, `Proxy-Authorization`,
`Cookie` and `X-Api-Key`. It honours the caller's redirect mode: `error` fails with
`fetch.redirected`, and `manual` returns the redirect unfollowed, which is how the MCP
client follows same-origin redirects.

## Logs

The console logger writes the same structured JSON records as the o11y plugin (every
step, tool call and harness event, `src/app/o11y/events.ts`) to the console, where
Workers Logs collects them. Every line passes through the harness's redactor, with the
request's keys registered. Workers invocation logs are off, because they would record
the request headers that carry the keys. There are no traces.

## Security

- **Identity.** Nobody is identified unless the operator sets `YAAH_ACCESS_TOKEN`.
  Isolation is structural: a request reaches only the object its own browser key names.
- **Keys** exist in the request headers and in the running harness's memory only. They
  are never written to storage, task history, the agent card or a log.
- **Least privilege.** The Worker declares only the assets binding and the two object
  bindings: no KV, D1, R2 or service binding.
- **Node.** `nodejs_compat_do_not_populate_process_env` keeps the Worker's variables and
  secrets out of `process.env`, so a user's `api_key_env` cannot read them.

## Building and testing

`bun run build:worker` builds the web chat into the assets directory and resolves
`workers.yml` into a static plugin list. `wrangler.jsonc` runs it as its build command,
so Workers Builds needs no setting. `bun run test:workers` runs the Worker, both object
classes and the assets on the local Workers runtime with `@cloudflare/vitest-plugin`,
with no Cloudflare account.

Whether a turn fits the Free plan's 10 ms CPU limit is not yet measured.
