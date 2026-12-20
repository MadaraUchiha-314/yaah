# T2, T3, T8 — integration, contract and abuse-case tests on workerd

Run on 2026-12-16 at commit 37af172, and again on 2026-12-20 at 734d857 after the Content-Security-Policy was added, with `bun run test:workers` (vitest 5 with `@cloudflare/vitest-plugin`, local workerd, no Cloudflare account). The same step runs in CI ([run](https://github.com/MadaraUchiha-314/yaah/actions/runs/49945983341)).

```
 Test Files  8 passed (8)
      Tests  48 passed (48)
```

T3(a), the HTTP adapter's parity with the SDK's Express handlers, runs under bun: `bun test test/contract/http-adapter.test.ts` gives 14 pass, 0 fail.

## Scenarios

| Row | Requirement | Scenario | File |
|-----|-------------|----------|------|
| T2 | R4.1 | the root path serves the web chat | `test/workers/assets.test.ts` |
| T8 | R6.3 (PR #15 review) | the web chat is served with a strict Content-Security-Policy | `test/workers/assets.test.ts` |
| T2 | R2.3, R2.4, R4.2 | a message streams a reply through the Worker | `test/workers/session.test.ts` |
| T2 | R2.2 | the card lists the Worker's own origin | `session.test.ts`, `front.test.ts` |
| T2 | R3.1–R3.3 | a task survives the session object being restarted | `session.test.ts` |
| T2 | R3.4 | an interrupted turn resumes on the next request | `session.test.ts` |
| T2 | R3.5 | two requests for one task run one after the other | `session.test.ts` |
| T2 | R2.5, R2.6 | a missing provider key is reported by name | `session.test.ts` |
| T2 | R5.6 | a setting not on Workers is refused by name | `session.test.ts` |
| T2 | R5.5 | the harness and its keys are dropped when idle | `session.test.ts` |
| T2 | R6.5, R4.4 | two browsers cannot see each other's tasks | `front.test.ts` |
| T2 | R6.4 | the access token is enforced only when set | `front.test.ts` |
| T2 | R1.5 | preview and production stores do not meet | `front.test.ts` |
| T2 | R6.6 | a mistyped operator limit keeps the default limit | `front.test.ts` |
| T3(b) | R3.1 | the persistence contract holds on the Durable Object SQL adapter | `test/workers/persistence.test.ts` |
| T8 | R6.6 (abuse 4) | a flood is refused by client address; too many open tasks are refused by client address | `admission.test.ts`, `security/front.test.ts` |
| T8 | R6.3 (abuse 1) | a key never reaches storage or logs | `security/session.test.ts` |
| T8 | R6.3 | a key echoed in a provider error is redacted | `security/session.test.ts` |
| T8 | R6.7 (abuse 3) | a plain-http, self-origin or redirecting URL is refused | `security/session.test.ts` |
| T8 | R6.5 (abuse 2) | another browser's task does not exist | `security/front.test.ts` |
| T8 | R6.4 | a missing or wrong token is refused | `security/front.test.ts` |
| T8 | abuse 5 | a cross-origin page is refused | `security/front.test.ts` |
| T8 | fail-closed | missing client address or browser key is refused | `security/front.test.ts` |
| T8 | abuse 6 | an oversized header is refused | `security/front.test.ts` |
| T8 | fail-closed | admission unavailable refuses with 503 | `security/front.test.ts` |
| T8 | R7.1, R7.2 | a turn writes structured log lines without the key | `security/logs.test.ts` |
