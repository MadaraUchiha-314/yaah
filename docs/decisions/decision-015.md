# decision-015 — Operator abuse limits on the workers build that a user's settings cannot raise

- **Status:** accepted
- **Date:** 2026-12-16
- **Work item:** [#14](https://github.com/MadaraUchiha-314/yaah/issues/14) · [design](../specs/issue-14/design.md#configuration)

## Decision

The two limits that protect the Worker from its callers, `max_requests_per_minute` and `max_open_tasks_per_caller`, apply as the lower of the operator's value and the user's. The operator sets them as the Worker variables `YAAH_MAX_REQUESTS_PER_MINUTE` and `YAAH_MAX_OPEN_TASKS_PER_CALLER` (defaults `120` and `20`, the server build's). An admission object per client address (`CF-Connecting-IP`) counts against them. Every other `[limits]` key applies as the user sets it.

## Context

On the workers build each user sends their own `config.toml`, which has a `[limits]` table. Most limits there bound the user's own agent: iterations, depth, compaction. Two exist to protect the operator from floods, and a caller who could set them would switch the protection off.

## Alternatives considered

- **Take the user's value.** Any caller could raise the limits to anything.
- **Refuse the two keys on Workers.** A user could no longer lower them for their own use, and a `config.toml` from another build would be refused.
- **Workers' rate-limiting binding** instead of an admission object. It is approximate per location and cannot count open tasks.

## Consequences

- A user can lower either limit, never raise it, with no error to read.
- The counts are exact across isolates, at the cost of one Durable Object call per API request. If the admission object cannot be reached, the request is refused with 503.
- A task whose session object was evicted mid-turn still counts as open until it ends, so the count errs toward refusing.
- Callers behind one address, such as an office NAT, share one budget.
