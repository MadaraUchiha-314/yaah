---
type: requirements
phase: requirements-definition
workItem: "issue-14"
status: draft
approvedBy: []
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
yaah harness behind it, on one origin. The only thing the operator adds is a model API
key as a Worker secret (and, by default, an access token — see Requirement 5).

Today yaah runs as a Node/Bun process (Express listener, SQLite file) or as a static
browser build with no server. Neither fits Workers. This work item adds a third build,
for Workers, that keeps tasks across Worker restarts.

Read closely: **Requirement 1** (zero-config deploy from the dashboard),
**Requirement 3** (tasks survive), and **Requirement 5 with the Security
considerations** — a Worker URL is public, and today's API has no authentication.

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
  B[Browser] --> A
  B -- "A2A, same origin" --> API
  API -- "secret key" --> M[Model provider]
```

## Introduction

[Issue #14](https://github.com/MadaraUchiha-314/yaah/issues/14) asks that:

- the yaah backend server runs on Cloudflare,
- the yaah front-end is deployed as a web app,
- the front-end talks to the backend.

A [follow-up comment](https://github.com/MadaraUchiha-314/yaah/issues/14#issuecomment-7760655511)
adds the acceptance bar: selecting the `yaah` GitHub repository in Cloudflare's
"Create an app" screen (Connect GitHub) should make everything work automatically.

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
   Worker's name if Cloudflare asks for it.
2. WHEN Workers Builds builds the repository THEN the build SHALL install dependencies
   from the lockfile, build the web chat and the Worker, and deploy one Worker.
3. IF the build includes a plugin that needs Node or Bun and is not available on the
   Workers runtime THEN the build SHALL fail, naming the composition entry and the
   module, before anything is deployed.
4. WHEN a push lands on the repository's production branch THEN Workers Builds SHALL be
   able to redeploy from it with the same configuration (no step that only works on a
   developer's machine).
5. The repository SHALL document the deployment in the README: the dashboard steps, the
   secrets to set, and the equivalent command-line deploy (`wrangler deploy`) for an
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
5. The Worker SHALL read its configuration (providers, model, limits) from the
   repository's checked-in Workers configuration and from Worker environment
   variables, and SHALL read credentials only from Worker secrets named by the existing
   `*_env` keys (for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`).
6. IF no credential is set for the configured model provider THEN the Worker SHALL still
   start and serve the web chat, and SHALL answer a message with a clear error naming
   the missing secret, never with a stack trace.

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
   next request (or scheduled heartbeat) the task SHALL resume from its last completed
   step, with any step that was in flight and is not safe to repeat reported to the
   model as unknown — the same rule the server build applies.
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

### Requirement 5 — Only the operator's users can spend the operator's model key

**User story:** As an operator, I want the public Worker URL not to let anyone on the
internet run the agent on my model key, so that deploying yaah does not expose me to
unbounded cost.

#### Acceptance criteria (EARS)

1. WHEN the Worker is deployed THEN it SHALL require an access token, set by the operator
   as a Worker secret (`YAAH_ACCESS_TOKEN`), on every A2A request.
2. IF the access token secret is not set THEN the Worker SHALL refuse every A2A request
   with an error that names the missing secret, and SHALL still serve the web chat and
   the agent card. (Fail closed: an unconfigured deployment is not an open one.)
3. IF an A2A request carries no token, or a token that does not match, THEN the Worker
   SHALL reject it before any task is created or any model is called, and SHALL compare
   tokens in constant time.
4. WHEN the web chat gets an authentication error THEN it SHALL ask the user for the
   access token, keep it for the browser session only, and retry.
5. WHERE the operator puts the Worker behind Cloudflare Access instead, the operator
   SHALL be able to turn the token check off with an explicit setting
   (`YAAH_AUTH = "cloudflare-access"`); the README SHALL say that the Worker then
   relies on Access entirely.
6. The limits that bound the server build — body size, part count and size, open tasks
   per caller, requests per minute per caller — SHALL apply on the Worker too, with the
   caller identified by Cloudflare's client address header (`CF-Connecting-IP`), never a
   header the client writes.

### Requirement 6 — Logs and errors are visible in Cloudflare

**User story:** As an operator, I want to see what the Worker does in the Cloudflare
dashboard, so that I can debug a deployment.

#### Acceptance criteria (EARS)

1. The Worker SHALL write its logs as structured console output, readable in Workers
   Logs, at the same levels and with the same redaction as the server build.
2. The Worker SHALL redact registered credentials (model keys, the access token) from
   every log line and every error returned to a caller.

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
- **Accessibility:** the one new screen (the access-token prompt) meets the web chat's
  existing bar (keyboard, labels, axe).

## Security considerations

- **Actors & trust:**
  - Everyone who holds the token is one trust level: the server build has no per-user
    task ownership, and this item adds none (see Out of scope).
  - *Operator* (trusted): owns the Cloudflare account, sets secrets, deploys.
  - *Users of the web chat* (trusted once they hold the access token).
  - *Anyone on the internet* (untrusted): the `*.workers.dev` URL is public and
    discoverable.
  - *Model output and tool results* (untrusted, as today).
- **Trust boundaries & data:**
  - The internet → the Worker's A2A API. Today's API is unauthenticated by design
    ([decision-004](../../decisions/decision-004.md) bounds it to loopback by default).
    On Workers there is no loopback, so this boundary needs authentication.
  - Worker secrets (model keys, access token) → the Worker. They are never sent to the
    browser, never written to storage and never logged.
  - The browser keeps the access token in session storage only; it is readable by
    scripts on the same origin, so the web chat keeps its rule of never injecting agent
    text as HTML.
  - Task data (conversations) is stored in Cloudflare durable storage in the operator's
    account.
- **Abuse cases (EARS):**
  1. WHEN an unauthenticated client sends an A2A request THEN the system SHALL reject it
     before a task is created or a model is called.
  2. IF `YAAH_ACCESS_TOKEN` is unset and `YAAH_AUTH` is not `cloudflare-access` THEN the
     system SHALL refuse every A2A request (fail closed).
  3. WHEN a client guesses tokens THEN the system SHALL compare in constant time and
     SHALL count the failed requests against the caller's per-minute limit.
  4. WHEN a client sets `X-Forwarded-For` or another header to change its identity THEN
     the system SHALL ignore it and use `CF-Connecting-IP`.
  5. WHEN a page on another origin sends a request with the user's browser THEN the
     system SHALL reject it by the existing `Origin` rule (the Worker's own origin plus
     `server.allowed_origins`).
  6. WHEN an error contains a secret THEN the system SHALL redact it before it reaches a
     log or a caller.
- **Fail closed:** missing access token, unknown `YAAH_AUTH` value, missing
  `CF-Connecting-IP` on an A2A request, or a configuration that does not validate →
  refuse the A2A request with a named error. The static web chat stays reachable so the
  operator can see what is wrong.

## Out of scope

- **Temporal** durable modes (`temporal-embedded`, `temporal-remote`) on Workers. The
  Worker uses its own durable storage; Temporal stays a server-build feature.
- Plugins that need a file system or a child process: stdio MCP servers, skills from a
  directory, agent plugins loaded from disk, file-based logging. Streamable-HTTP MCP
  servers stay in; whether OTLP trace export runs in the Worker is a design choice.
- The terminal chat (`yaah tui`) against a deployed Worker: it gains no access-token
  option in this item.
- User accounts, per-user identity, or OAuth. One shared token (or Cloudflare Access)
  is the whole authentication model in this item.
- Cloudflare Pages (the legacy flow), GitLab, and custom domains beyond what Cloudflare
  sets up on its own.
- Automated deploys from CI to a Cloudflare account owned by the project. Workers
  Builds deploys on push; this repository holds no Cloudflare credentials.

## Open questions

- **Authentication default** — Requirement 5 makes a shared access token the default
  and offers Cloudflare Access as the alternative. Asked on the ticket with this as the
  default; see the ticket thread.

## Review comments

> Appended by the-loop's `record-feedback` hook when a human gate approves with
> comments (issue-109). Append-only and attributed: an approval never silently
> discards a reviewer's suggestions, and the feedback travels with the document
> it concerns rather than living in a side-channel tracker.
