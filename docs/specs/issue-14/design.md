---
type: design
phase: design
workItem: "issue-14"
status: approved
approvedBy: ["MadaraUchiha-314"]
overrides: {}
---

# Design: Make yaah deployable as a Cloudflare full-stack app

> Phase 2 of 3 (requirements → design → tasks). Derives from the approved
> [requirements](requirements.md), and is reviewed with `testing-plan.md` at the
> `design-approval` gate.

## The short version

yaah gets a fourth build, **workers**, deployed as one Cloudflare Worker with three
parts:

- **The front**, a stateless Worker. It serves the web chat as static assets. On every
  API request it checks the origin, the optional access token and the per-caller limits.
  Then it hands the request to the caller's session object.
- **A session object**, one Durable Object per browser. It runs the yaah harness, the
  same one the browser build runs, with the user's configuration and keys from that
  request. It keeps tasks in the object's own SQLite storage. Two browsers never share
  an object, so a browser can only reach its own tasks.
- **An admission object**, one Durable Object per client IP address. It counts requests
  per minute and open tasks for that address.

The web chat sends three things with every API request, as headers: the user's
settings (configuration as TOML), their keys, and a random browser key. Nothing is
stored in Cloudflare except task history.

Start with **Interfaces → API and schema** (the headers and the refusals), then
**Security design**. Two things are unproven until a real deploy, and the testing plan
measures both:

- whether the Workers **Free plan's CPU limit** is enough,
- whether Workers Builds runs **`bun`**.

```mermaid
flowchart LR
  B["Browser<br/>web chat + settings<br/>(config, keys, browser key)"]
  subgraph W["Worker 'yaah' (one origin)"]
    F["Front<br/>assets · origin · token · limits"]
    A[("Admission object<br/>one per client IP")]
    S[("Session object<br/>one per browser key<br/>harness + SQLite")]
  end
  P["Providers, MCP servers,<br/>sub-agents the user chose"]
  B -- "GET / (assets)" --> F
  B -- "A2A + settings headers" --> F
  F -- "count / release" --> A
  F -- "forward (settings in memory)" --> S
  S -- "https only, user's key" --> P
```

## Interfaces

### CLI and scripts

- **New script `build:worker`**. It builds the web chat into the Worker's assets
  directory. It resolves `src/compositions/workers.yml` into a static plugin list, the
  same way `build:browser` resolves `browser.yml`. It fails, naming the entry and the
  module, when a plugin needs Node (R1.3).
- **`wrangler`** becomes a development dependency. `npx wrangler deploy` (production)
  and `npx wrangler preview` (other branches) are the only deploy commands. Wrangler
  runs `build:worker` itself through the config's build command, so Workers Builds
  needs no build-command setting (R1.1, R1.2).
- **`yaah` CLI:** no change. The `tui` gains no access-token option (out of scope).

### Configuration

**Wrangler config.** A new `wrangler.jsonc` sits at the repository root, which is what
Workers Builds reads (R1.1). It declares:

| Setting | Value | Why |
|---|---|---|
| `main` | the Worker entry | The front and both object classes. |
| `build.command` | `bun run build:worker` | The dashboard's default build setting is left empty. |
| `assets` | the built web chat, bound so the front sees API paths first | R4.1 |
| `compatibility_date`, `compatibility_flags: ["nodejs_compat"]` | current date at implementation | Some dependencies import Node built-ins that the flag supplies. |
| `durable_objects.bindings` + `migrations` (`new_sqlite_classes`) | `SESSIONS`, `ADMISSION` | SQLite-backed objects, also available on the Free plan |
| `vars.YAAH_STORE` | `"production"` | The name prefix of every object (see Previews) |
| `vars` for the operator's abuse limits | same defaults as the server build | Limits a user's settings cannot raise |
| `observability` | logs on, **invocation logs off** | Invocation logs record request headers, and the key header must not be logged (R6.2). |
| `previews` | the same `durable_objects.bindings` and `vars`, with `YAAH_STORE = "preview"` | R1.5 |

**Previews (R1.5).** Previews inherit nothing, so the `previews` block redeclares both
object bindings and the variables. It sets `YAAH_STORE` to `"preview"`. Every object
name is derived from `YAAH_STORE` plus a key. So even if Cloudflare gives Previews and
production the same object namespace, a Preview never opens a production object.

**Operator settings, all optional:**

- `YAAH_ACCESS_TOKEN` (a Worker secret) closes the API (R6.4).
- The abuse-limit variables replace the defaults.
- `YAAH_ALLOWED_ORIGINS` (a variable) lists origins allowed besides the Worker's own.

The README lists these settings and nothing else (R1.6).

**`config.toml`, as a user sends it.** It is the same format and the same schema as
every other build (R5.2, R5.3). The workers build checks the schema, then applies one
more rule: **workers applicability**, a single list kept in one module that both the
settings screen and the Worker read. A setting on the list is refused with
`config.not-on-workers`, which names the key (R5.6). The refused settings are:

- `composition` other than `"workers"`;
- `durable.mode` other than `"none"`, and the whole `[durable.temporal]` table;
- any key that names a file or directory: `data_dir`, `o11y.log_file`, the skills and
  agent-plugin directories;
- stdio MCP servers (a `command` instead of a `url`);
- `o11y.otlp_endpoint` and `[o11y.langfuse]`. The o11y plugin is Node-only, so the
  Worker logs to the console only;
- `[server]` keys other than `allowed_origins`. The Worker has no listener to
  configure, and its origin rule is the operator's.
- `overrides` that name a module. As in the browser build, an override may only
  reconfigure or disable an entry.

**User limits and operator limits are separate.** The `[limits]` keys that bound the
agent apply as the user sets them: `max_iterations`, `max_agent_depth`, compaction and
the rest. The two keys that protect the Worker from callers are
`max_open_tasks_per_caller` and `max_requests_per_minute`. For these two the Worker
takes the **lower** of the operator's value and the user's value. A caller cannot raise
a limit that exists to protect the operator.

### API and schema

The paths are the server build's:

- `/.well-known/agent-card.json`
- `/a2a` (JSON-RPC)
- `/a2a/rest` (HTTP+JSON)

Request and response bodies are unchanged. Streaming is Server-Sent Events, as today
(R2.3).

**New request headers.** The web chat sends these. Any A2A client may send them.

| Header | Content | Required | Size cap |
|---|---|---|---|
| `X-Yaah-Browser` | the browser key: 256 random bits, base64url | yes, on `/a2a*` | 64 B |
| `X-Yaah-Config` | the user's `config.toml`, base64url | no (absent → the checked-in defaults) | 32 KiB |
| `X-Yaah-Credentials` | JSON object, secret name → value, base64url | no | 8 KiB |
| `Authorization: Bearer <token>` | the access token | only when `YAAH_ACCESS_TOKEN` is set | — |

The credentials header carries only names the configuration refers to (`api_key_env`
and the other `*_env` keys). Names nobody refers to are dropped.

**The agent card (R2.2).**

- When a request carries settings headers, the card comes from that caller's session
  object, built from their configuration.
- Without them, the front builds a card from the checked-in defaults with every
  model-provider entry disabled. A plain `curl` gets a valid card without starting a
  provider that has no key.
- Either way the card's URL is the Worker's own public origin, taken from the request.

**Refusals.** Each is an A2A error, or a plain JSON error before the A2A layer, with a
named code. None carries a stack trace or a header value.

| Condition | Where | HTTP | Code |
|---|---|---|---|
| Origin not the Worker's own and not allowed | front | 403 | existing origin-guard error |
| `YAAH_ACCESS_TOKEN` set and token missing or wrong | front | 401 | `auth.token` |
| `CF-Connecting-IP` missing | front | 400 | `request.no-client-address` |
| `X-Yaah-Browser` missing or malformed on `/a2a*` | front | 400 | `request.no-browser-key` |
| header over its cap; body, part count or part size over the limit | front | 413 | existing limit errors |
| requests per minute or open tasks over the limit | admission | 429 | existing limit errors |
| configuration invalid under the schema | session | 400 | existing `config.*` errors, each naming its key |
| setting not applicable on Workers | session | 400 | `config.not-on-workers`, naming the key |
| URL not `https:`, or the Worker's own origin | session | 400 | `config.url-refused`, naming the key |
| provider key missing, or rejected by the provider | session | A2A task `failed` / error | the existing provider error, naming the setting (R2.6) |

### Persisted formats

- **Session object storage.** The five yaah stores (conversation, state, plans, inbox,
  journal) use the same SQLite schema as the server build, in the object's own SQLite
  database (R3.1). Nothing else is written there, and no credential is.
- **Admission object storage.** For each client address: a one-minute request count,
  plus the ids of its open tasks, each paired with the session object that holds it.
  It holds no task content.
- **Browser storage:**
  - `localStorage` holds the configuration TOML and the keys, under two separate
    entries. "Forget settings" clears both (R5.4).
  - `localStorage` also holds the browser key.
  - `sessionStorage` holds the access token (R6.4: once per browser session).
- **Server build and CLI:** no change.

### User-visible behaviour

- `/` serves the web chat. It talks to its own origin, with nothing to configure (R4.1,
  R4.2).
- **First visit:** no model is configured, so the web chat opens **Settings** instead of
  sending a message (R5.7). A user with only a key can pick a provider, paste the key
  and save.
- **Settings** has a form view and a TOML view of one configuration, plus a **Keys**
  section and **Forget settings**. It validates on save and shows every invalid key
  inline (R5.1–R5.4, R5.6). See **UI/UX design**.
- **Access token:** when the Worker answers `auth.token`, the web chat shows a
  one-field dialog. It keeps the token for the browser session and retries the request
  (R6.4).
- **Chat:** every behaviour in
  [user-interfaces](../../capabilities/user-interfaces.md) is kept, including
  `/?attach`, which finds this browser's open task (R4.3, R4.4). The Temporal workflow
  link is not shown, because there is no workflow.
- **Interrupted task:** the next request from that browser wakes the session object. The
  harness restarts, and the existing recovery resumes the task (R3.4). A step that was
  in flight and is not safe to repeat reaches the model as unknown, as today.

## Architecture

### Components

```mermaid
flowchart TB
  subgraph Build["Build (Workers Builds or a developer machine)"]
    WY["workers.yml composition"] --> RES["composition resolver<br/>(shared with build:browser)"]
    RES -- "refuses Node-only plugins" --> MOD["static plugin list"]
    VITE["vite: web chat"] --> ASSETS["assets/"]
    MOD --> WR["wrangler bundle"]
  end
  subgraph Runtime["Worker 'yaah'"]
    FRONT["Front (fetch handler)"]
    subgraph SO["Session object (per browser key)"]
      ADP["HTTP adapter<br/>(Request → SDK transport handlers)"]
      H["yaah harness<br/>(createBrowserHarness path)"]
      CORE["core: stores on object SQLite"]
      OUT["guarded fetch<br/>(https only, not own origin)"]
      ADP --> H --> CORE
      H --> OUT
    end
    ADM["Admission object (per client IP)"]
    FRONT --> ADM
    FRONT --> ADP
  end
  WR --> FRONT
  ASSETS --> FRONT
```

**Front.** A stateless fetch handler, in this order:

1. Paths outside the API go to the assets binding (R4.1).
2. Check the `Origin` with the existing origin rule, and the access token when it is
   set. Check the client address (`CF-Connecting-IP` only; `X-Forwarded-For` is
   ignored), the browser key, and every size cap.
3. Ask the admission object for that address to admit the request.
4. Forward the request to the session object named `YAAH_STORE + ":" +
   SHA-256(browser key)`.

The front holds no state. It is the server build's `guards` chain, rewritten over the
Fetch API instead of Express, and it reuses the same rule functions.

**Session object.** It is the yaah harness, started the way the browser build starts it:

- **Composition.** A composition resolved at build time is walked with `ctx.use`. The
  workers composition is `browser.yml` with three entries changed:
  - `core` keeps the five stores on the object's SQLite, through a SQL adapter. The
    stores are already written against a small `exec` / `prepare` interface, and
    transactions map onto the object's synchronous transaction.
  - `harness-target` serves the Worker's public origin instead of the in-memory
    address.
  - A console logger stands in for the Node-only o11y plugin. It writes structured
    JSON lines through the redactor at the configured level (R7.1).

  `runtime`, `durable` (in-process), `api-server` and `heartbeat` come from `app.yml`
  unchanged.
- **Settings.** The harness is started with the request's configuration over the
  checked-in defaults, and with the request's keys as `credentials` (R2.5). The keys are
  also registered with the redactor (R6.3).
- **One harness per object.** The harness is kept while the object is active. It
  belongs to one settings digest, a hash of configuration plus keys that is held in
  memory only. A request with a different digest waits for running turns to end, then
  the harness is restarted with the new settings.
- **Dropping keys.** When no request is open and no turn is running, the harness is
  disposed, and the keys go with it (R5.5).
- **HTTP adapter.** It turns a `Request` into a call on the A2A SDK's JSON-RPC and REST
  transport handlers, and their results, streams included, into a `Response`. It must
  produce the same responses as the SDK's Express handlers. Contract tests check that.
- **Guarded fetch.** Every outbound call from the harness goes through it: providers,
  MCP clients, A2A sub-agents, speech. It allows only `https:` URLs whose origin is not
  the Worker's own, and checks every redirect hop again (R6.7).

**Admission object.** It holds the per-address counters that the server build kept in
process memory, because a single Worker isolate cannot see other isolates' traffic.

- **Before forwarding:** the front asks it to admit the request.
  - It refuses when the address has made too many requests in the last minute.
  - For a message that creates a task, it also refuses when the address already has too
    many open tasks.
- **Open-task count:** the session object reports a task opening or ending to it, with
  no task content.
- **Stale counts:** a task whose session object was evicted mid-task still counts as
  open until the task ends. The count then errs toward refusing, which is safe.

### A request, end to end

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant F as Front
  participant A as Admission (IP)
  participant S as Session (browser key)
  participant P as Provider
  B->>F: POST /a2a message/stream + settings headers
  F->>F: origin, token, caps, browser key
  F->>A: admit(caller, creates task?)
  A-->>F: ok
  F->>S: forward (headers in memory only)
  S->>S: validate config, applicability, URLs
  S->>S: start or reuse harness (digest)
  S->>P: model call (user's key, guarded fetch)
  P-->>S: stream
  S-->>B: SSE status / artifact events
  S->>A: task opened / ended
```

### Why this arrangement

- **One object per browser, not per task or per context.** `tasks/get` and `cancel`
  carry only a task id. One object per browser holds all of that browser's tasks, so
  `/?attach` and task lists work unchanged, and another browser's task is simply not
  there (R6.5). It also gives R3.5 for free: an object handles one event at a time
  against one copy of its state.
- **Reuse the browser build's harness path.** The browser build already proves that
  the kernel, the loop, A2A handling and the providers run without Node. The Worker adds
  only storage, a logger, a target and an HTTP adapter.
- **Settings in headers, not in the A2A message.** Message metadata is written to task
  history. Headers are not, so a key never reaches storage (R6.2).
- **No alarms, no background resume.** The Worker has no key between requests. Resume
  happens when the user's next request wakes the object, which is already how the
  api-server recovers open tasks at start (R3.4).

### Plan limits (NFR)

The plan values below are from memory of Cloudflare's published limits. Verification
rechecks them against the docs.

| Limit | Free plan | Paid plan | What the design does |
|---|---|---|---|
| CPU time per request | 10 ms | 30 s (configurable) | Model and tool waits are I/O, not CPU. Starting the harness costs CPU each time an object wakes. Verification measures a cold start and one turn. If the Free plan is exceeded, the README says the Paid plan is needed. Nothing is cut to fit. |
| Worker size (compressed) | 3 MB | 10 MB | The build reports the size. Verification records it against both limits. |
| Durable Objects | SQLite-backed only | same | Both classes are SQLite-backed. |
| Wall time of a streaming request | no limit while the client is connected | same | Long streams are fine. A closed tab may let the object be evicted mid-turn, which R3.4 covers. |

`docs/architecture/architecture.md` gains the workers build next to the browser build,
and a sub-document, `docs/architecture/workers.md`, holds this section in short.

## Technology choices

| Choice | Chosen | Alternatives | Why |
|---|---|---|---|
| Hosting shape | One Worker with static assets and Durable Objects | Pages + Functions; Worker + separate assets site | Requirements ask for one Worker on one origin. Pages is out of scope. |
| Task storage | Durable Object SQLite, existing schema | D1; KV; R2 | Same SQL as the server build. Strong consistency inside one object. No extra binding to provision. Also on the Free plan. D1 adds a network hop and a shared database across users. |
| Isolation unit | Object per browser key (hashed) | Per context id; per task | Task-id-only A2A calls must find their task. The other units cannot route `tasks/get`. |
| Per-caller limits | Admission object per client address | Workers rate-limiting binding; in-isolate memory | Isolate memory sees only its own traffic. The rate-limiting binding is approximate per location and counts nothing like open tasks. One object does both exactly. |
| Settings transport | Request headers, base64url | A2A message metadata; a settings endpoint storing them | Metadata is persisted, and a stored copy breaks R6.2. Headers live for the request only. |
| Build | `build.command` in `wrangler.jsonc` runs a bun script (vite for assets, the existing composition resolver); wrangler bundles | `@cloudflare/vite-plugin` | Reuses the browser build's resolver and its Node-only refusal. Adds one dev dependency (`wrangler`) instead of two. |
| Local tests | `@cloudflare/vitest-pool-workers` on the local Workers runtime (workerd), vitest already in the repo | Miniflare scripts; tests against a real account | Runs Durable Objects locally in CI with no account (NFR). |
| Access token | Optional secret, `Authorization: Bearer`, constant-time compare (`crypto.subtle.timingSafeEqual` on SHA-256 digests) | Cloudflare Access only | Requirement 6.4. The operator can still put Cloudflare Access in front. |
| Settings screen | Form generated from the existing config JSON schema, plus a TOML view of the same document | A hand-built form for every section | It covers every option the schema has (R5.1) and stays complete when the schema grows. Model, providers and keys get hand-arranged groups at the top. |

The durable choices are recorded as decisions in the same PR:

- object per browser key;
- settings in headers and never stored;
- operator limits that a user cannot raise.

## UI/UX design

| Artifact | Type | Location / link | Covers (screen · requirement) | Status |
|----------|------|-----------------|-------------------------------|--------|
| `design/settings.html` | html-prototype | [`design/settings.html`](design/settings.html) | Settings (form, Keys, TOML, errors, forget) · R5.1–R5.7; access-token dialog · R6.4 | draft |

- **Flows and states:**
  1. **First visit**: no model, so Settings opens, with a notice.
  2. **Form view**:
     - Model.
     - Providers: OpenAI, Anthropic, and an added OpenAI-compatible provider with a
       `base_url`.
     - Keys: one password field per secret the configuration names.
     - MCP servers, sub-agents, limits, compaction, inbox, speech, each a collapsible
       section.
  3. **TOML view**: the same document as text. Import is a paste. Export copies or
     downloads it without keys.
  4. **Save**: each invalid key is shown inline and in a summary at the top; a
     not-on-Workers key gets its own message.
  5. **Forget settings**: confirm, then clear.
  6. **Access-token dialog.**
- **Design system:** the web chat's tokens (shadcn neutral, light and dark, plus the
  attention and ok tokens in `styles.css`) and its existing `ui/` components: button,
  input, textarea, collapsible. No new component library.
- **Accessibility and responsiveness:**
  - Every field has a visible label. Errors are linked with `aria-describedby`, and the
    error summary takes focus on a failed save.
  - The dialogs trap focus and close on Escape.
  - Key fields are `type=password` with a show toggle, `autocomplete="off"`.
  - The layout works at 400 px. Motion is reduced under `prefers-reduced-motion`.
  - No serious or critical axe violation.
- **Evidence:** screenshots of the draft prototype are in `design/screenshots/`:
  - [first visit](design/screenshots/settings-first-visit.png)
  - [save with errors](design/screenshots/settings-errors.png)
  - [access-token dialog at 400 px](design/screenshots/access-token-400px.png)

  They are retaken when the prototype is locked.

## Security design

**AuthN/AuthZ.**

- **Identification.** Nobody is identified by default. When the operator sets
  `YAAH_ACCESS_TOKEN`, the front requires `Authorization: Bearer` on every `/a2a*` and
  card request. It compares SHA-256 digests with `timingSafeEqual` before anything else
  runs (abuse 5).
- **Authorization** is structural. A request reaches only the object named by its own
  browser key, so a task of another browser cannot be listed, read, attached to or
  cancelled: it does not exist there (abuse 2).
- **The browser key** is 256 random bits from `crypto.getRandomValues`. The object name
  is its SHA-256 digest plus the store prefix, so the key never appears in the
  dashboard or in logs.

**Input validation and injection surfaces.**

| Ingress | Validation |
|---|---|
| Headers | Size-capped and base64url-decoded at the front. A malformed header is refused, never ignored. |
| `X-Yaah-Config` | Parsed by the shared TOML parser and schema validator. Then the workers applicability list. Then every URL in it: provider `base_url`, MCP `url`, sub-agent URLs, speech endpoints. A URL must be `https:` and not the Worker's own origin (abuse 3). |
| `X-Yaah-Credentials` | Must be a flat string map. Keys the config does not name are dropped. |
| A2A bodies | Body size and part limits as in the server build, then the SDK's own validation. |
| Model output and tool results | Untrusted, as today. The web chat's rule of never injecting agent text as HTML is kept, which also protects the keys in `localStorage`. |
| SQL | Statements are fixed strings with bound parameters, as in the server build. No input forms SQL. |
| Command and path injection | No surface: the Worker has no file system or shell. |
| Prompt injection | Unchanged from the server build. Tool permissions and limits apply as configured. |

**Secrets handling.**

- **The repository and wrangler config hold no secret.** `YAAH_ACCESS_TOKEN`, when used,
  is a Worker secret set by the operator.
- **User keys are request-scoped:**
  - They exist only in the request headers and in the running harness's memory.
  - They are registered with the redactor for the harness's lifetime, and dropped with
    it.
  - They are never placed in message metadata, task state, storage, the agent card or a
    log.
- **Workers invocation logs are off**, because they would record request headers.
  Console logs pass through the redactor (abuse 1, abuse 7).

**Least privilege.**

- **The front** has the assets binding and the two object bindings. It reads no
  storage.
- **The session object** reaches only its own storage, plus the network through the
  guarded fetch.
- **The admission object** holds counters only.
- **No other bindings** are declared: no KV, no D1, no R2, no service bindings.

**Fail-closed behaviour.** Each condition below gets its named refusal from the
Interfaces table:

- a missing client address;
- a missing or malformed browser key;
- an oversized or malformed header;
- an invalid configuration;
- a not-on-Workers setting;
- a refused URL;
- a missing or wrong token, when one is set.

If the admission object cannot be reached, the request is refused with 503, not let
through. A provider key that is missing is reported, never replaced: the Worker has no
key of its own.

**Abuse-case coverage.**

| Abuse case (requirements) | Mechanism | Negative test |
|---|---|---|
| 1. Credential persisted or logged | Headers only. Redactor registration. No metadata path. Invocation logs off. | After a full turn with a known key, read the object's whole SQLite database and every captured log line. Neither contains the key. |
| 2. Cross-context access | Object per browser key | Browser B calls `tasks/get`, `cancel`, list and `/?attach` with browser A's task id. Each answers as if the task does not exist. |
| 3. Non-https or self-origin URL | Config URL check and guarded fetch with a redirect re-check | Config with `http:`, with the Worker's origin, and with an https URL redirecting to `http:` is refused with `config.url-refused`, and no outbound call is made. |
| 4. Flood | Admission object by `CF-Connecting-IP`; `X-Forwarded-For` ignored | Over the per-minute limit → 429 before the session object is called. A forged `X-Forwarded-For` does not change the count. |
| 5. Missing or wrong token | Front check, constant time | No token and a wrong token → 401, no object called. |
| 6. Cross-origin page | Existing origin rule at the front | Foreign `Origin` → 403. |
| 7. Credential in an error | Redactor on errors and logs | A provider error echoing the key reaches the caller and the log redacted. |

## Testing strategy

Each requirement is proved at the lowest level that can prove it.

**Unit tests (bun):**

- the workers applicability rules;
- the URL rule;
- header decoding and caps;
- the operator-versus-user limit rule;
- the settings digest;
- the SQL adapter, against a fake with the object's transaction semantics.

**Integration tests (`@cloudflare/vitest-pool-workers`).** They run the real Worker,
both object classes and the assets on the local Workers runtime in CI, with a fake
model provider on an https test origin.

- Scenarios:
  - `Scenario: a message streams a reply through the Worker`
  - `Scenario: a task survives the session object being restarted`
  - `Scenario: an interrupted turn resumes on the next request`
  - `Scenario: two browsers cannot see each other's tasks`
  - `Scenario: the card lists the Worker's own origin`
  - `Scenario: a setting not on Workers is refused by name`
  - `Scenario: the access token is enforced only when set`
- Each abuse case in the table above is also a scenario.

**Contract tests** compare the HTTP adapter's responses with the SDK's Express handlers
for the same calls.

**Browser end-to-end tests** run Playwright against `wrangler dev`. They cover the
settings flow, first-visit settings, the token dialog, `/?attach`, and an axe check of
the new screens.

**Real deployment.** The real Workers Builds deploy, the Preview URL, the plan limits
and Workers Logs are proved by hand once, from the dashboard, with screenshots.

The executable detail is in `testing-plan.md`.

## Open questions

- **Bun in Workers Builds.** The build command runs `bun`. I expect Cloudflare's build
  image to have bun and to install from `bun.lock`, but I have not checked this against
  Cloudflare's docs. The first Preview build of the implementation confirms it. If it does not hold, the fallback is `npx` / `npm` for the
  build command, with no design change.
- **Free plan CPU.** Measured in verification. The outcome changes only the README's
  plan note.

## Review comments

> Appended by the-loop's `record-feedback` hook when a human gate approves with
> comments (issue-109). Append-only and attributed: an approval never silently
> discards a reviewer's suggestions, and the feedback travels with the document
> it concerns rather than living in a side-channel tracker.

### 2026-12-16 — approved

**@MadaraUchiha-314** wrote:

approved
