---
type: testing-plan
phase: test-planning
workItem: "issue-14"
status: approved
approvedBy: ["MadaraUchiha-314"]
overrides: {}
---

# Testing plan: Make yaah deployable as a Cloudflare full-stack app

> Derived from the approved [requirements](requirements.md) and the draft
> [design](design.md), **before** `tasks.md`. Each task's `_Test:_` names a row of the
> matrix below. Authored at `test-planning`, completed at `verification`.
>
> **This file is executable content.** It names commands an agent will run, so review it
> like code. Credentials appear **by reference only**, never by value.

## The short version

Most of the proof runs locally, with no Cloudflare account:

- **T2, integration:** the real Worker and both Durable Object classes run on the local
  Workers runtime (`@cloudflare/vitest-pool-workers`), against a scripted model provider.
- **T8, security:** one negative test for each abuse case.
- **T4, end to end:** Playwright drives the web chat served by `wrangler dev`.

Two things only a real account can show:

- **T11, manual:** one dashboard deploy from Connect GitHub, a Preview URL from a pull
  request branch, and Workers Logs.
- **T7, plan limits:** the plan-limit measurements, which decide the README's plan note.

Every existing suite must still pass unchanged (T10). Check two things:

- **T8:** each trust boundary in the design has its negative test.
- **T11:** it is the only manual row. It needs the operator's Cloudflare account and
  cannot run in CI.

## Test matrix

| # | Type | Applies? | Scope / what it proves | Where it runs |
|---|------|----------|------------------------|---------------|
| T1 | Unit | yes | Workers applicability rules; URL rule; header decoding and caps; operator-versus-user limits; settings digest; credential-name filtering; settings ↔ TOML round trip in the web chat | `bun run test:unit` |
| T2 | Integration (scenario) | yes | Front + session object + admission object + assets on workerd: streaming, persistence across restart, resume, isolation, card, refusals, token | `bun run test:workers` (new: vitest with `@cloudflare/vitest-pool-workers`) |
| T3 | Contract | yes | (a) The HTTP adapter answers the same as the SDK's Express handlers for the same JSON-RPC and REST calls, streams included. (b) The existing persistence contract suite (`test/contract/persistence.test.ts`) passes on the Durable Object SQL adapter. | `bun run test:workers` (contract files) |
| T4 | End-to-end | yes | The web chat on `wrangler dev`: first visit opens settings; save a config; chat streams a reply; reload `/?attach`; token dialog when the token is set; forget settings | `bun run test:e2e:workers` (new Playwright config against `wrangler dev`) |
| T5 | UI / visual | yes | Screenshots of the built settings screen and token dialog, compared by eye with the locked prototype `design/settings.html` (light, dark, 400 px) | captured by the T4 run |
| T6 | Snapshot | n/a | The repository keeps no snapshot tests. Its UI checks are behavioural and axe-based, and T5 covers the visual match. | |
| T7 | Performance / plan limits | yes | Compressed Worker size against 3 MB and 10 MB; CPU time of a cold session-object start and of one turn, from Workers Logs on the real deploy | `npx wrangler deploy --dry-run --outdir dist/worker-dry` (size); Workers Logs on the T11 deploy (CPU) |
| T8 | Security / abuse case | yes | Negative test per abuse case 1–7 and per fail-closed condition in `design.md` §Security design | `bun run test:workers` (files under `test/workers/security/`) |
| T9 | Accessibility | yes | Axe on the settings screen and token dialog (no serious or critical violation); keyboard-only path through settings; 400 px; reduced motion | inside `bun run test:e2e:workers` |
| T10 | Regression of existing builds | yes | Server, CLI and browser builds unchanged (NFR): the full existing check | `bun run check`, `bun run test:e2e`, `bun run build:browser` |
| T11 | Manual deployment | yes | R1 on the real platform. Connect GitHub with no setting changed; production deploy works; a PR branch gives a working Preview whose tasks are apart from production; logs in Workers Logs with no key; README steps followed literally. | Cloudflare dashboard, by hand |
| T12 | Build failure on a Node-only plugin | yes | R1.3: adding a Node-only entry to `workers.yml` fails `build:worker`, naming entry and module, before deploy | `bun run test:unit` (resolver test with a fixture composition) |
| T13 | Migration / upgrade | n/a | No existing data moves. The Durable Object classes are new, and other builds' stores are untouched. A first-migration check is part of T11. | |
| T14 | Chaos | n/a as its own row | The restart and interrupted-turn cases run in T2, by restarting the object on workerd. The existing `test:chaos` (process crash) covers the server build and is not changed. | |

## Scenarios & requirement trace

| Row | Requirement(s) | Scenario / case |
|-----|----------------|-----------------|
| T1 | R5.3, R5.6, R6.6, R6.7, R5.5 | applicability list refuses each listed key; URL rule (`http:`, own origin, `https:` allowed); header caps; `min(operator, user)` limits; digest changes with config or key; unknown credential names dropped |
| T1 | R5.2 | TOML export holds no key; import then export round-trips |
| T2 | R2.3, R2.4, R4.2 | `Scenario: a message streams a reply through the Worker` |
| T2 | R3.1, R3.2, R3.3 | `Scenario: a task survives the session object being restarted` |
| T2 | R3.4 | `Scenario: an interrupted turn resumes on the next request` |
| T2 | R3.5 | `Scenario: two requests for one task run one after the other` |
| T2 | R6.5, R4.4 | `Scenario: two browsers cannot see each other's tasks` |
| T2 | R2.2 | `Scenario: the card lists the Worker's own origin` (with and without settings headers) |
| T2 | R2.5, R2.6 | `Scenario: a missing provider key is reported by name` |
| T2 | R5.6 | `Scenario: a setting not on Workers is refused by name` |
| T2 | R6.4 | `Scenario: the access token is enforced only when set` |
| T2 | R4.1 | `Scenario: the root path serves the web chat` |
| T2 | R1.5 | `Scenario: preview and production stores do not meet` (same browser key, `YAAH_STORE` differs, different object) |
| T3 | R2.3 | adapter parity per method: `message/send`, `message/stream`, `tasks/get`, `tasks/cancel`, `tasks/resubscribe`, REST equivalents, error shapes |
| T3 | R3.1 | persistence contract suite on the Durable Object SQL adapter |
| T4 | R4.1–R4.4, R5.1, R5.4, R5.7, R6.4 | first visit → settings; save → chat streams; `/?attach`; token dialog; forget settings |
| T5 | R5.1, R6.4 | built screens match the prototype states |
| T7 | NFR (plan limits) | size and CPU recorded against Free and Paid limits |
| T8 | Abuse 1 / R6.2, R6.3, R7.2 | `Scenario: a key never reaches storage or logs` (dump the object's SQLite and captured logs after a turn; grep for the key) |
| T8 | Abuse 2 / R6.5 | `Scenario: another browser's task does not exist` (`tasks/get`, `cancel`, list, attach) |
| T8 | Abuse 3 / R6.7 | `Scenario: a plain-http, self-origin or redirecting URL is refused` (no outbound call recorded) |
| T8 | Abuse 4 / R6.6 | `Scenario: a flood is refused by client address` (429 before the session object; forged `X-Forwarded-For` ignored) |
| T8 | Abuse 5 / R6.4 | `Scenario: a missing or wrong token is refused` (401, no object called) |
| T8 | Abuse 6 | `Scenario: a cross-origin page is refused` (403) |
| T8 | Abuse 7 / R7.2 | `Scenario: a key echoed in a provider error is redacted` |
| T8 | Fail closed | `Scenario: missing client address or browser key is refused`; `Scenario: an oversized header is refused`; `Scenario: admission unavailable refuses with 503` |
| T9 | NFR (accessibility) | axe, keyboard-only, 400 px, reduced motion on the new screens |
| T10 | NFR (no change) | all existing suites green |
| T11 | R1.1, R1.2, R1.4, R1.5, R1.6, R7.1 | manual walk-through below |
| T12 | R1.3 | resolver refuses a Node-only plugin with entry and module named |

## Verification environment

- **Repositories:** this repository only.
- **Services:**
  - All local. `@cloudflare/vitest-pool-workers` starts workerd inside the test run.
  - T4 starts `wrangler dev` from its Playwright config (`webServer`). It uses the local
    runtime, with no Cloudflare login (`--local` is the default).
- **Fixtures and data:**
  - A **scripted model provider**: an `https:` test origin served inside the test
    runtime (a fetch mock in vitest-pool-workers; a route in Playwright). It reuses the
    scripted-LLM fixtures under `test/fixtures` where they fit.
  - A fixture composition with one Node-only entry, for T12.
- **Credentials:**
  - Local tests use a fake key, the literal fixture value `sk-test-issue14`. It is not a
    secret: the abuse-1 test greps for it.
  - T11 uses the operator's own provider key, typed into the deployed web chat. It is
    never written anywhere.
  - Optionally, the T11 token check uses the Cloudflare Worker secret
    `YAAH_ACCESS_TOKEN`, set in the dashboard. Its value never appears here.
- **Bring-up:** `bun install --frozen-lockfile && bun run build:worker`.
- **Tear-down:** none locally. For T11, the operator may delete the Worker from the
  dashboard after verification.
- **T11 prerequisites, on the operator's side:**
  - a Cloudflare account;
  - the Workers Builds GitHub connection already set up (it exists: the failing checks on
    PR #15 come from it).
- **If bring-up fails:** record it under Verification results, leave the dependent rows
  unticked, and escalate on the PR. An environment that never came up does not pass the
  gate.

### T11 manual procedure

1. In the Cloudflare dashboard: **Create an app → Connect GitHub → `yaah`**. Change
   nothing except the Worker name if asked. Deploy.
2. Open the `*.workers.dev` URL. The settings screen opens on the first visit. Configure
   a provider and key. Send a message. It streams.
3. Reload with `/?attach`. The task is still there.
4. Redeploy, by pushing to the production branch. Reload. History is still there.
5. Push a branch and open a PR. The Workers Builds check goes green and gives a Preview
   URL. The same browser on the Preview URL does not see production tasks.
6. Workers Logs shows the Worker's structured lines. A search for the key finds nothing.
7. Optional: set `YAAH_ACCESS_TOKEN`. The web chat asks for it once. A wrong token is
   refused.
8. Record the CPU time of the first request after a deploy, and of one turn, from
   Workers Logs (T7).

## Evidence plan

All evidence is redacted before commit: no key, no token, no account id, no personal
data. Screenshots are cropped to the page.

| Row | Evidence | Path under `evidence/` |
|-----|----------|------------------------|
| T1 | test summary (counts, duration) | `unit.md` |
| T2, T3, T8 | scenario table and run output of `test:workers` | `integration.md` |
| T4, T9 | Playwright run output and axe results | `e2e.md` |
| T5 | screenshots: settings (first visit, errors, saved) light and dark, token dialog at 400 px; a GIF of first visit → settings → chat | `ui/*.png`, `ui/first-visit-flow.gif` |
| T7 | size from the dry-run; CPU figures from Workers Logs, compared with plan limits | `plan-limits.md` |
| T10 | `bun run check` and `bun run test:e2e` output | `regression.md` |
| T11 | dashboard screenshots: build log, deployed URL, Preview check on the PR, Workers Logs search | `deploy/*.png`, `deploy.md` |
| T12 | resolver test output | inside `unit.md` |

## Verification activities

- [x] T1, T12 — `bun run test:unit`
- [x] T2, T3, T8 — `bun run test:workers`
- [x] T4, T5, T9 — `bun run test:e2e:workers`
- [ ] T7 — `npx wrangler deploy --dry-run --outdir dist/worker-dry`, plus CPU from the T11 deploy
- [x] T10 — `bun run check && bun run test:e2e && bun run build:browser`
- [ ] T11 — manual procedure above, on the operator's account, with the operator

## Verification results

Run on 2026-12-16 at commit 37af172 (macOS), with CI on Linux for 7d9e51a, the last code commit: [run](https://github.com/MadaraUchiha-314/yaah/actions/runs/49945983341), all five PR checks green.

| Activity | Command / procedure | Outcome | Evidence |
|----------|--------------------|---------|----------|
| T1, T12 | `bun run test:unit` | pass: 815 pass, 1 known macOS-only skills failure that passes on Linux CI; workers rules 87/87, settings 9/9, resolver 14/14 | [unit.md](evidence/unit.md) |
| T2, T3, T8 | `bun run test:workers`; `bun test test/contract/http-adapter.test.ts` | pass: 48/48 on workerd (47 at 37af172, plus the CSP test at 734d857); adapter parity 14/14 | [integration.md](evidence/integration.md) |
| T4, T5, T9 | `bun run test:e2e:workers` | pass: 9/9, axe clean light and dark; screenshots compared by eye with the prototype | [e2e.md](evidence/e2e.md), [ui/](evidence/ui/), [flow capture](evidence/ui/first-visit-flow.webm) |
| T7 (size) | `npx wrangler deploy --dry-run --outdir dist/worker-dry` | pass: 766 KiB gzipped, under 3 MB (Free) and 10 MB (Paid) | [plan-limits.md](evidence/plan-limits.md) |
| T10 | `bun run check`; `bun run build:browser`; `bun run test:e2e` in CI | pass: 1310 pass, 2 known macOS-only failures that pass on Linux CI; browser build OK; CI green | [regression.md](evidence/regression.md) |
| T7 (CPU) | Workers Logs on the T11 deploy | pending: needs the operator | — |
| T11 | manual procedure above | pending: needs the operator | — |

**Not executed:** T11 and the CPU half of T7 need the operator's Cloudflare account. They were asked for on [#14](https://github.com/MadaraUchiha-314/yaah/issues/14). The flow capture is a WebM, not a GIF: no GIF encoder is installed on the verification machine.

## Review comments

> Appended by the-loop's `record-feedback` hook when a human gate approves with
> comments (issue-109). Append-only and attributed: an approval never silently
> discards a reviewer's suggestions, and the feedback travels with the document
> it concerns rather than living in a side-channel tracker.

### 2026-12-16 — approved

**@MadaraUchiha-314** wrote:

approved
