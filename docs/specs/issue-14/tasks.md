---
type: tasks
phase: tasks-breakdown
workItem: "issue-14"
status: draft
approvedBy: []
overrides: {}
---

# Tasks: Make yaah deployable as a Cloudflare full-stack app

> The last spec artifact (requirements → design → testing plan → tasks). A DAG of
> implementation tasks derived from the approved [design](design.md) and
> [testing plan](testing-plan.md). Each `_Test:_` names a row of the testing plan's
> matrix.

## The short version

Fifteen tasks in four tracks, all in this repository:

- **Platform (1–2).** Task 1 comes first. It adds `wrangler.jsonc` (with its `previews`
  block), a Worker that serves the web chat, and the `test:workers` runner. It is also
  the commit that turns the `Workers Builds: yaah` check green.
- **Pure rules (3–6).** Applicability, URL, header, limit and digest rules, the guarded
  fetch and the console logger. They need no runtime, so they can run in parallel.
- **Worker (7–10).** The SQL adapter, the HTTP adapter, the session object, the
  admission object and the front. Most of the risk sits here: the HTTP adapter must
  match the SDK's Express handlers (T3), and the front holds every trust boundary (T8).
- **Web app and docs (11–15).** The settings screen, the token dialog, end-to-end tests,
  docs, and the final regression and size check.

The manual deploy (T11) and the CPU measurement (T7) are not tasks. They run at the
`verification` node, with the operator.

## Task list

TDD invariant: no production code without a failing test that motivates it. Write the
test first, watch it go red, then make it green. Security-relevant tasks name the
negative test that proves the boundary holds.

- [x] 1. Platform skeleton: Wrangler config, a Worker that serves assets, the Workers test runner
  - Add dev dependencies `wrangler` and `@cloudflare/vitest-pool-workers`.
    _Done as `@cloudflare/vitest-plugin`: `vitest-pool-workers` is deprecated under that
    name, and no release of it accepts the repository's vitest 5._
  - `wrangler.jsonc` at the repository root: `main`, `build.command` = `bun run build:worker`,
    `assets`, `compatibility_date`, `compatibility_flags: ["nodejs_compat"]`, both
    Durable Object bindings and the `new_sqlite_classes` migration, `vars.YAAH_STORE =
    "production"`, the operator limit vars, `observability` with invocation logs off,
    and `previews` redeclaring bindings and vars with `YAAH_STORE = "preview"`.
  - A first `build:worker` that runs the vite build of the web chat into the assets
    directory (the composition step comes in task 2).
  - Worker entry: non-API paths go to the assets binding. The two object classes exist
    as stubs.
  - `test:workers` script and its vitest config.
  - _Depends on:_ none
  - _Requirements:_ R1.1, R1.2, R1.5, R4.1
  - _Test:_ T2 — `bun run test:workers`, `Scenario: the root path serves the web chat` (red→green). The `Workers Builds: yaah` check on PR #15 also turns green.
- [x] 2. `workers.yml` composition and the resolver step of `build:worker`
  - `src/compositions/workers.yml`: `browser.yml` with `core`, `harness-target` and the
    logger entries changed, per design §Session object.
  - `build:worker` resolves it with the shared resolver in `src/browser/build/resolve.ts`
    and fails before deploy when an entry needs Node, naming the entry and the module.
  - _Depends on:_ 1
  - _Requirements:_ R1.3, R2.1
  - _Test:_ T12 — `bun run test:unit`, resolver test with a fixture composition holding one Node-only entry (red→green)
- [x] 3. Workers settings rules (one shared module, read by the Worker and the settings screen)
  - The workers applicability list → `config.not-on-workers`, naming the key.
  - The URL rule (`https:` only, not the Worker's own origin) over provider `base_url`,
    MCP `url`, sub-agent and speech URLs → `config.url-refused`, naming the key.
  - `min(operator, user)` for `max_open_tasks_per_caller` and `max_requests_per_minute`.
  - Credential-name filtering: drop names the configuration does not refer to.
  - _Depends on:_ none
  - _Requirements:_ R5.3, R5.6, R6.6, R6.7
  - _Test:_ T1 — `bun run test:unit`: each listed key refused by name; `http:` and own-origin refused, `https:` allowed; a user cannot raise an operator limit; unknown credential names dropped (red→green)
- [x] 4. Header codec and settings digest
  - Decode `X-Yaah-Browser` (64 B), `X-Yaah-Config` (32 KiB) and `X-Yaah-Credentials`
    (8 KiB, flat string map) from base64url. A malformed or oversized header is refused,
    never ignored.
  - The settings digest: a hash of configuration plus keys, held in memory only.
  - The object name: `YAAH_STORE + ":" + SHA-256(browser key)`.
  - _Depends on:_ none
  - _Requirements:_ R5.5, R6.2, R1.5
  - _Test:_ T1 — `bun run test:unit`: caps, malformed input, non-string credential values, digest changes with config or key, object name differs by `YAAH_STORE` (red→green)
- [x] 5. Guarded fetch
  - Every outbound call from the harness (providers, MCP, sub-agents, speech) goes
    through it. It allows only `https:` URLs whose origin is not the Worker's own, and
    re-checks every redirect hop.
  - _Depends on:_ 3
  - _Requirements:_ R6.7
  - _Test:_ T1 — `bun run test:unit` for the rule; T8 — `test/workers/security/`, `Scenario: a plain-http, self-origin or redirecting URL is refused` (no outbound call recorded) (red→green)
- [x] 6. Console logger plugin with the redactor
  - Structured JSON lines to the console at the configured level, through the existing
    redactor. It stands in for the Node-only o11y plugin in `workers.yml`.
  - Request keys are registered with the redactor for the harness's lifetime.
    _Done by the existing path: `createBrowserHarness` builds one redactor per harness
    and registers every credential, so the keys go when the harness is disposed._
  - _Depends on:_ none
  - _Requirements:_ R7.1, R7.2, R6.3
  - _Test:_ T1 — `bun run test:unit`: a registered key in a log line or error is redacted (red→green)
- [x] 7. Durable Object SQL adapter for the persistence stores
  - Implement the `SqlDatabase` interface (`src/harness/core/sql.ts`) over the object's
    SQLite storage. Map `transaction()` onto the object's synchronous transaction.
  - A `core` entry that opens the five stores on it.
  - _Depends on:_ 1
  - _Requirements:_ R3.1, R3.2, R3.3
  - _Test:_ T3(b) — `bun run test:workers`: `test/contract/persistence.test.ts` cases run against the adapter (red→green)
- [x] 8. HTTP adapter: `Request` → A2A SDK transport handlers → `Response`
  - JSON-RPC (`/a2a`), REST (`/a2a/rest`) and SSE streams, with the same responses as
    the SDK's Express handlers.
    _Done: the parity test is `test/contract/http-adapter.test.ts`, run by `bun run test`
    and `test:node`. The adapter uses the Fetch API only, so it needs no workerd; the
    Worker scenarios of task 9 exercise it there._
  - _Depends on:_ 1
  - _Requirements:_ R2.3
  - _Test:_ T3(a) — `bun run test:workers`: parity per method (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`, `tasks/resubscribe`, REST equivalents, error shapes) (red→green)
- [x] 9. Session object
  - Validate the request's settings: schema, then task 3's rules. Start the harness on
    the `createBrowserHarness` path with the `workers.yml` composition, the request's
    configuration and its keys as `credentials`.
  - Keep one harness per settings digest. A different digest waits for running turns,
    then restarts the harness. Dispose the harness, and its keys, when no request is
    open and no turn runs.
  - Recover open tasks on wake (existing `ctx.durable.recover`). Report task open and end
    to the admission object, with no task content.
    _Done. Also: `nodejs_compat_do_not_populate_process_env`, so a user's `*_env` key
    cannot read the operator's secrets from `process.env`; the lazily imported Temporal
    path is aliased to a module that throws, since the rules refuse it anyway._
  - The agent card from the caller's configuration, with the Worker's public origin.
  - _Depends on:_ 2, 3, 4, 5, 6, 7, 8
  - _Requirements:_ R2.1–R2.6, R3.1–R3.5, R5.5, R5.6, R6.2, R6.3
  - _Test:_ T2 — `bun run test:workers`: `a message streams a reply through the Worker`; `a task survives the session object being restarted`; `an interrupted turn resumes on the next request`; `two requests for one task run one after the other`; `a missing provider key is reported by name`; `a setting not on Workers is refused by name`. T8: `a key never reaches storage or logs`; `a key echoed in a provider error is redacted` (red→green)
- [x] 10. Admission object
  - Per `CF-Connecting-IP`: a one-minute request count and the ids of open tasks, each
    paired with its session object. Refuse with the existing 429 errors.
  - _Depends on:_ 1, 3
  - _Requirements:_ R6.6
  - _Test:_ T8 — `bun run test:workers`: `a flood is refused by client address` (429 before the session object; a forged `X-Forwarded-For` ignored) (red→green)
- [x] 11. Front
  - The server build's guard chain over the Fetch API, reusing the rule functions in
    `src/app/api-server/guards.ts`: origin rule plus `YAAH_ALLOWED_ORIGINS`; the access
    token (`Authorization: Bearer`, SHA-256 digests compared with `timingSafeEqual`);
    `CF-Connecting-IP` required; browser key required on `/a2a*`; every size cap.
  - Admit through the admission object (unreachable → 503), then forward to the session
    object named by task 4.
  - The default agent card without settings headers: checked-in defaults, every
    model-provider entry disabled.
    _Done. The default card comes from a session object named `<YAAH_STORE>:card`, a
    name no browser key can produce. The front drops `Authorization` before forwarding._
  - _Depends on:_ 4, 9, 10
  - _Requirements:_ R2.2, R4.2, R6.4, R6.5, R1.5
  - _Test:_ T2 — `the card lists the Worker's own origin`; `two browsers cannot see each other's tasks`; `the access token is enforced only when set`; `preview and production stores do not meet`. T8 — `another browser's task does not exist`; `a missing or wrong token is refused`; `a cross-origin page is refused`; `missing client address or browser key is refused`; `an oversized header is refused`; `admission unavailable refuses with 503` (red→green)
- [x] 12. Workers end-to-end runner
  - `test:e2e:workers`: a Playwright config whose `webServer` runs `wrangler dev`, plus a
    scripted model-provider route.
    _Done: the scripted provider is a local https server with a throwaway certificate
    that `wrangler dev` trusts through `NODE_EXTRA_CA_CERTS`. The Worker and its guard
    are unchanged for the test; nothing a user can trigger bypasses them._
  - _Depends on:_ 11
  - _Requirements:_ R4.1, R4.2
  - _Test:_ T4 — `bun run test:e2e:workers`: the web chat loads from the Worker and a message streams (red→green)
- [x] 13. Settings screen in the web chat
  - Built from the locked prototype `design/settings.html` with the web chat's tokens and
    `ui/` components.
  - A form generated from the config JSON schema, with hand-arranged Model, Providers and
    Keys groups at the top. A TOML view of the same document; export holds no key.
  - Validation on save with task 3's rules; inline errors and a focused summary.
  - "Forget settings" clears both `localStorage` entries.
  - First visit with no model opens Settings.
  - The web chat sends `X-Yaah-Browser`, `X-Yaah-Config` and `X-Yaah-Credentials` on every
    API request. The browser key is made once with `crypto.getRandomValues`.
    _Done. The screen and the headers exist only in the web chat `build:worker` builds
    (Vite mode `workers`); the server build's web chat is unchanged._
  - _Depends on:_ 3, 12
  - _Requirements:_ R5.1–R5.7, R4.2, R4.3, R4.4
  - _Test:_ T1 — settings ↔ TOML round trip, export without keys; T4 — first visit → settings, save → chat streams, `/?attach`, forget settings; T5 — screenshots against the prototype (light, dark, 400 px); T9 — axe, keyboard-only, reduced motion (red→green)
- [x] 14. Access-token dialog
  - On `auth.token`, a one-field dialog. Keep the token in `sessionStorage` and retry the
    request.
  - _Depends on:_ 13
  - _Requirements:_ R6.4
  - _Test:_ T4 — token dialog when `YAAH_ACCESS_TOKEN` is set; T5 — dialog at 400 px; T9 — focus trap, Escape, axe (red→green)
- [x] 15. Docs, decisions and the final local checks
  - README: the dashboard steps and the operator settings, nothing else (R1.6).
  - `docs/architecture/architecture.md` gains the workers build;
    `docs/architecture/workers.md` holds the design in short.
  - Capability docs: `browser-build.md` or a new workers page, `configuration-and-cli.md`,
    `api-security.md`, `user-interfaces.md`.
  - Decisions: object per browser key; settings in headers and never stored; operator
    limits a user cannot raise.
  - Run the full regression and the size check.
  - _Depends on:_ 1–14
  - _Requirements:_ R1.6, NFR (no change to other builds, plan limits)
  - _Test:_ T10 — `bun run check && bun run test:e2e && bun run build:browser`; T7 (size) — `npx wrangler deploy --dry-run --outdir dist/worker-dry`
  - _Done:_ docs in 579a6a6 and 7d9e51a. All 5 CI checks green on 7d9e51a. Locally `bun run check` gives 1310 pass and the 2 known macOS-only skills failures; `build:browser` passes. Dry-run size: 4354 KiB, 766 KiB gzipped.

## Dependency graph (DAG)

```mermaid
flowchart LR
  T1["1 platform skeleton"] --> T2["2 workers.yml + resolver"]
  T1 --> T7["7 DO SQL adapter"]
  T1 --> T8["8 HTTP adapter"]
  T1 --> T10["10 admission object"]
  T3["3 settings rules"] --> T5["5 guarded fetch"]
  T3 --> T10
  T3 --> T9
  T3 --> T13
  T4["4 header codec + digest"] --> T9["9 session object"]
  T4 --> T11
  T2 --> T9
  T5 --> T9
  T6["6 console logger"] --> T9
  T7 --> T9
  T8 --> T9
  T9 --> T11["11 front"]
  T10 --> T11
  T11 --> T12["12 e2e runner"]
  T12 --> T13["13 settings screen"]
  T13 --> T14["14 token dialog"]
  T14 --> T15["15 docs + final checks"]
```

Tasks 1, 3, 4 and 6 have no dependencies and can start together.

## Checkpoints

- **After each task:** the task's own test goes red, then green. Run `bun run test:unit`,
  and `bun run test:workers` once task 1 exists. Record the test command and the
  red→green transition in the task's commit.
- **After task 1:** push. The `Workers Builds: yaah` check must go green on PR #15. It
  also answers the design's open question on whether Workers Builds runs `bun`.
- **After task 11:** the full `bun run test:workers` (T2, T3, T8) is green.
- **After task 15:** `bun run check && bun run test:e2e && bun run build:browser` (T10).
- **Then the `verification` node** executes `testing-plan.md`, including the manual
  deploy (T11) and the CPU measurement (T7) with the operator. The review phases follow,
  with the self/critic rounds and the security review gate
  (`evidence/security-review.md`).

## Review comments

> Appended by the-loop's `record-feedback` hook when a human gate approves with
> comments (issue-109). Append-only and attributed: an approval never silently
> discards a reviewer's suggestions, and the feedback travels with the document
> it concerns rather than living in a side-channel tracker.
