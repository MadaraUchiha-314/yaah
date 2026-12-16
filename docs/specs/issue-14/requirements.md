---
type: requirements
phase: requirements-definition
workItem: "issue-14"
status: approved
approvedBy: ["MadaraUchiha-314"]
collaborators: [product-manager, architect, engineer, approver]
overrides: {}
---

# Requirements: Make yaah deployable as a Cloudflare full-stack app

> Phase 1 of 3 (requirements → design → tasks). Following the Kiro spec approach
> (https://kiro.dev/docs/specs/). This phase MUST be reviewed and approved by the
> required collaborators before moving to design.

## The short version

An operator opens Cloudflare's **Create an app → Connect GitHub** screen, picks the
`yaah` repository, and gets one Cloudflare Worker that serves both the web chat and the
yaah harness behind it, on one origin. The operator adds nothing: the Cloudflare
account holds no credential. Each user configures yaah in the web app — the same
options as `~/.yaah/config.toml`, their own provider URLs and their own keys — and the
browser keeps that configuration.

Today yaah runs as a Node/Bun process (Express listener, SQLite file) or as a static
browser build with no server. Neither fits Workers. This work item adds a third build,
for Workers, that keeps tasks across Worker restarts.

Read closely: **Requirement 1** (zero-config deploy from the dashboard),
**Requirement 3** (tasks survive), and **Requirements 5 and 6 with the Security
considerations** — a Worker URL is public, every user's key passes through it, and
today's API has no authentication.

```mermaid
flowchart LR
  GH[GitHub: yaah repo] -- "Connect GitHub (Workers Builds)" --> CB[Cloudflare build + wrangler deploy]
  CB --> W
  subgraph W["One Worker, one origin"]
    A[Static assets: web chat]
    API["A2A API: /a2a, agent card"]
    S[("Durable storage: tasks, conversations")]
    API --> S
  end
  B["Browser: web chat + user's config and keys"] --> A
  B -- "A2A + user's config, same origin" --> API
  API -- "user's key, per request" --> M[Model provider the user chose]
```

## Introduction

[Issue #14](https://github.com/MadaraUchiha-314/yaah/issues/14) asks that:

- the yaah backend server runs on Cloudflare,
- the yaah front-end is deployed as a web app,
- the front-end talks to the backend.

A [follow-up comment](https://github.com/MadaraUchiha-314/yaah/issues/14#issuecomment-7760655511)
adds the acceptance bar: selecting the `yaah` GitHub repository in Cloudflare's
"Create an app" screen (Connect GitHub) should make everything work automatically.
A [review comment on PR #15](https://github.com/MadaraUchiha-314/yaah/pull/15#discussion_r4941495145)
sets the configuration model: the user configures every option from the web app, as
they would in `~/.yaah/config.toml`, including their own URLs and tokens, and yaah
stores no default token in the Cloudflare account.

What exists today and is reused:

- The **browser build** (`src/compositions/browser.yml`, `bun run build:browser`)
  already proves the kernel, core loop, A2A request handling and model providers run
  without Node. It replaces each Node-only plugin and fails the build when one slips in.
- The **web chat** (`vite build`) is already a static bundle that talks A2A to a
  harness URL.
- The **server build** is the reference for behaviour: A2A over HTTP, the agent card,
  the limits in [api-security](../../capabilities/api-security.md), persistent tasks.

## Requirements

### Requirement 1 — Deploy from the Cloudflare dashboard with no repository edits

**User story:** As an operator, I want to select the `yaah` repository in Cloudflare's
"Create an app → Connect GitHub" flow and get a working deployment, so that I do not
have to learn the build or edit files to try yaah on Cloudflare.

#### Acceptance criteria (EARS)

1. The repository SHALL carry, at its root, the Cloudflare Workers configuration that
   Workers Builds reads, so that the flow's default build and deploy commands produce a
   working Worker without the operator changing any build setting other than the
   Worker's name if Cloudflare asks for it, and without setting any secret.
2. WHEN Workers Builds builds the repository THEN the build SHALL install dependencies
   from the lockfile, build the web chat and the Worker, and deploy one Worker.
3. IF the build includes a plugin that needs Node or Bun and is not available on the
   Workers runtime THEN the build SHALL fail, naming the composition entry and the
   module, before anything is deployed.
4. WHEN a push lands on the repository's production branch THEN Workers Builds SHALL be
   able to redeploy from it with the same configuration (no step that only works on a
   developer's machine).
5. WHEN a push lands on any other branch (a pull request) THEN Workers Builds' Preview
   command (`npx wrangler preview`) SHALL succeed and produce a working Preview URL of
   that branch. Previews inherit no production settings, so every binding the Worker
   reads SHALL be declared for Previews too, and a Preview SHALL keep its tasks apart
   from production's.
6. The repository SHALL document the deployment in the README: the dashboard steps, the
   optional settings, and the equivalent command-line deploy (`wrangler deploy`) for an
   operator who does not use the dashboard.

### Requirement 2 — The backend runs on Workers

**User story:** As an operator, I want the yaah harness to run inside the Worker, so
that the agent works with no other server.

#### Acceptance criteria (EARS)

1. The system SHALL provide a Workers composition, alongside `server.yml`, `cli.yml`
   and `browser.yml`, that an operator can override by id from configuration the same
   way as the other builds.
2. WHEN the Worker receives a request for `/.well-known/agent-card.json` THEN it SHALL
   return the agent card, listing the Worker's own public URL as the A2A endpoint.
3. WHEN the Worker receives an A2A request at the JSON-RPC path (`/a2a`) or the
   HTTP+JSON path (`/a2a/rest`) THEN it SHALL handle it with the same A2A request
   handling as the server build, including streaming responses.
4. WHEN a client sends a message to a new or existing task THEN the Worker SHALL run
   the agent loop for that task — model calls, tool calls, task state transitions — and
   stream status and artifact events back, as the server build does.
5. WHEN a request arrives THEN the Worker SHALL run it with the configuration and
   credentials that the request's user supplied (Requirement 5), over the Worker's own
   checked-in defaults. The checked-in defaults SHALL hold no credential.
6. IF the user's configuration names no credential for the configured model provider,
   or the provider rejects it, THEN the Worker SHALL answer with a clear error naming
   the missing or rejected setting, never with a stack trace or the key itself.

### Requirement 3 — Tasks survive Worker restarts

**User story:** As a user of the web chat, I want a long-running task to still be there
after the Worker is evicted, redeployed or moved, so that a conversation is not lost.

#### Acceptance criteria (EARS)

1. The system SHALL store each task, its conversation and its inbox in durable storage
   on Cloudflare, not in a single isolate's memory.
2. WHEN the Worker instance that last handled a task is evicted or redeployed THEN the
   next request for that task SHALL find the task with its full history and state.
3. WHEN a client sends `{ action: "complete" }` or cancels a task THEN the task SHALL
   end exactly as in the server build, and stay ended after a restart.
4. WHILE a task is working, IF the Worker instance running it is stopped THEN on the
   next request from that task's user the task SHALL resume from its last completed
   step, with any step that was in flight and is not safe to repeat reported to the
   model as unknown — the same rule the server build applies. The Worker holds no
   credential of its own, so a task cannot resume without its user's next request.
5. Two requests for the same task arriving at the same time SHALL be handled one after
   the other against one copy of the task's state, never against two diverging copies.

### Requirement 4 — The front-end is served as a web app and talks to the backend

**User story:** As a user, I want to open the Worker's URL in a browser and chat with
the agent, so that I need nothing installed.

#### Acceptance criteria (EARS)

1. WHEN a browser requests `/` on the Worker THEN it SHALL receive the web chat, served
   as static assets by the same Worker.
2. The web chat SHALL reach the A2A API on its own origin, with no URL to configure.
3. The web chat SHALL keep every behaviour listed in
   [user-interfaces](../../capabilities/user-interfaces.md) — states in words, streaming
   transcript, tool calls, questions, complete and cancel, `/?attach`, reduced motion,
   400 px, keyboard-only, no serious or critical axe violation — except the Temporal
   workflow link, which does not apply.
4. WHEN the user reloads the page with `/?attach` THEN the web chat SHALL take up the
   task that is open on the Worker, as it does against the server build.

### Requirement 5 — The user configures yaah from the web app

**User story:** As a user, I want to set every option I would set in
`~/.yaah/config.toml` — providers, my own URLs, my own keys — from the web app, so that
I can use a deployed yaah with my own accounts and nothing is pre-configured for me.

#### Acceptance criteria (EARS)

1. The web chat SHALL offer a settings screen covering every `config.toml` option that
   applies to the Workers build: the model, providers and their `base_url`, the
   credentials each provider's `api_key_env` names, OpenAI-compatible providers,
   Streamable-HTTP MCP servers, A2A sub-agents, limits, compaction, inbox triage and
   speech.
2. The settings screen SHALL also accept the configuration as TOML text, in the same
   format as `~/.yaah/config.toml`, and SHALL export it the same way — without the
   credentials.
3. WHEN the user saves settings THEN the web chat SHALL validate them against the same
   configuration schema the other builds use, and SHALL name each invalid key.
4. The web chat SHALL keep the configuration and credentials in the browser only, and
   SHALL offer to forget them.
5. WHEN the web chat sends a request THEN it SHALL send the user's configuration and
   credentials with it, and the Worker SHALL use them for that request only.
6. IF a setting does not apply on Workers (a stdio MCP server, a Temporal durable mode,
   a file path) THEN the settings screen SHALL say so and the Worker SHALL refuse it with
   a named error rather than ignore it.
7. WHILE no model is configured, the web chat SHALL open the settings screen instead of
   sending a message.

### Requirement 6 — No credential lives in Cloudflare; access is open unless the operator closes it

**User story:** As an operator, I want to deploy yaah without storing any key in my
Cloudflare account, and optionally limit who can use it, so that the deployment costs
me nothing in model spend and exposes no secret of mine.

#### Acceptance criteria (EARS)

1. The deployed Worker SHALL need no secret to work. The repository SHALL hold no
   credential and the checked-in configuration SHALL name none.
2. The Worker SHALL never store a user's credential: not in durable storage, not in
   task or conversation history, not in logs, not in the agent card.
3. WHEN a user's credential reaches the Worker THEN the Worker SHALL register it with
   the redactor for that request, so no error or log line carries it.
4. WHERE the operator sets a Worker secret `YAAH_ACCESS_TOKEN`, the Worker SHALL require
   that token on every A2A request, SHALL compare it in constant time, and the web chat
   SHALL ask for it once per browser session. WHERE it is not set, the A2A API SHALL be
   open to anyone who supplies their own configuration.
5. Each task SHALL be reachable only through the context id that created it, which the
   web chat generates unguessably and keeps in the browser. Listing or attaching to
   tasks (`/?attach`) SHALL return only the tasks of the caller's own context.
6. The limits that bound the server build — body size, part count and size, open tasks
   per caller, requests per minute per caller — SHALL apply on the Worker too, with the
   caller identified by Cloudflare's client address header (`CF-Connecting-IP`), never a
   header the client writes.
7. The Worker SHALL call only `https:` URLs from a user's configuration, and never its
   own origin.

### Requirement 7 — Logs and errors are visible in Cloudflare

**User story:** As an operator, I want to see what the Worker does in the Cloudflare
dashboard, so that I can debug a deployment.

#### Acceptance criteria (EARS)

1. The Worker SHALL write its logs as structured console output, readable in Workers
   Logs, at the same levels and with the same redaction as the server build.
2. The Worker SHALL redact credentials (users' keys, the access token) from every log
   line and every error returned to a caller.

## Non-functional requirements

- **Runs on the Workers runtime as Cloudflare ships it:** the build uses Cloudflare's
  documented Node compatibility only where a dependency needs it, and stays within the
  Worker bundle size limit of the Workers Free plan where possible. Where a plan limit
  forces a choice (for example CPU time per request on long streams), the design names
  it.
- **No new runtime dependency** where the platform or an installed package already
  does the job (`wrangler` is a development dependency, used only to build and deploy).
- **The existing builds do not change behaviour:** `server.yml`, `cli.yml`,
  `browser.yml` and their tests pass unchanged.
- **Same quality bar:** `bun run check` passes; the new build has unit and integration
  tests that run in CI without a Cloudflare account (on the local Workers runtime).
- **Accessibility:** the new screens (settings, the optional access-token prompt) meet
  the web chat's existing bar (keyboard, labels, axe).

## Security considerations

- **Actors & trust:**
  - *Operator* (trusted): owns the Cloudflare account, deploys, may set
    `YAAH_ACCESS_TOKEN`. Holds no model key in Cloudflare.
  - *Users of the web chat* (untrusted by each other): each brings their own
    configuration and keys. Where an access token is set, only token holders are users.
  - *Anyone on the internet* (untrusted): the `*.workers.dev` URL is public and
    discoverable.
  - *User-supplied configuration* (untrusted input): URLs, MCP servers and sub-agents
    the Worker will call on the user's behalf.
  - *Model output and tool results* (untrusted, as today).
- **Trust boundaries & data:**
  - The internet → the Worker's A2A API. Open by default: with no operator key there is
    no operator spend to protect. The operator can close it with `YAAH_ACCESS_TOKEN`.
  - User credentials: browser → Worker (HTTPS, per request) → the provider the user
    chose. The Worker is the one place a key exists in clear outside the browser; it
    keeps it in memory for the request only.
  - The browser keeps configuration and keys in its own storage; scripts on the same
    origin can read them, so the web chat keeps its rule of never injecting agent text
    as HTML.
  - Task data (conversations) is stored in Cloudflare durable storage in the operator's
    account. The operator can read it; the README SHALL say so.
  - User-supplied URLs → outbound calls from the Worker: the Worker becomes a fetcher
    on the user's behalf.
- **Abuse cases (EARS):**
  1. WHEN a user's credential reaches the Worker THEN the system SHALL NOT persist it or
     write it to a log, a task, an error or a response.
  2. WHEN a visitor tries to list, read, attach to or act on a task of another context
     THEN the system SHALL refuse it as if the task did not exist.
  3. WHEN a user configures a non-`https:` URL, or the Worker's own origin, as a
     provider, MCP server or sub-agent THEN the system SHALL refuse the configuration
     with a named error, so the Worker cannot be turned into a plain-HTTP or
     self-calling relay.
  4. WHEN a client floods the Worker THEN the per-caller limits SHALL reject it before
     any outbound call, counting the caller by `CF-Connecting-IP`; a client-written
     `X-Forwarded-For` SHALL be ignored.
  5. WHERE `YAAH_ACCESS_TOKEN` is set, WHEN a request carries no token or a wrong one THEN
     the system SHALL reject it before a task is created or an outbound call is made,
     comparing in constant time.
  6. WHEN a page on another origin sends a request with the user's browser THEN the
     system SHALL reject it by the existing `Origin` rule.
  7. WHEN an error contains a credential THEN the system SHALL redact it before it
     reaches a log or a caller.
- **Fail closed:** a configuration that does not validate, a setting that does not
  apply on Workers, a non-`https:` URL, a missing `CF-Connecting-IP` on an A2A request,
  or (when set) a missing or wrong access token → refuse the request with a named error.
  The Worker never falls back to a credential of its own, because it has none.

## Out of scope

- **Temporal** durable modes (`temporal-embedded`, `temporal-remote`) on Workers. The
  Worker uses its own durable storage; Temporal stays a server-build feature.
- Plugins that need a file system or a child process: stdio MCP servers, skills from a
  directory, agent plugins loaded from disk, file-based logging. Streamable-HTTP MCP
  servers stay in; whether OTLP trace export runs in the Worker is a design choice.
- The terminal chat (`yaah tui`) against a deployed Worker: it gains no access-token
  option in this item.
- User accounts, per-user identity, or OAuth, and syncing a user's settings across
  browsers. The optional shared token is the whole access model in this item.
- Server-side background work for a task between a user's requests (heartbeat-driven
  resumes): the Worker has no credential to call a model with.
- Cloudflare Pages (the legacy flow), GitLab, and custom domains beyond what Cloudflare
  sets up on its own.
- Automated deploys from CI to a Cloudflare account owned by the project. Workers
  Builds deploys on push; this repository holds no Cloudflare credentials.

## Open questions

- **Authentication default** — resolved by the
  [review comment on PR #15](https://github.com/MadaraUchiha-314/yaah/pull/15#discussion_r4941495145):
  users bring their own configuration and keys, so the access token is optional
  (Requirement 6) rather than the default.

## Review comments

> Appended by the-loop's `record-feedback` hook when a human gate approves with
> comments (issue-109). Append-only and attributed: an approval never silently
> discards a reviewer's suggestions, and the feedback travels with the document
> it concerns rather than living in a side-channel tracker.

### 2026-12-16 — approved

**@MadaraUchiha-314** wrote:

approved
