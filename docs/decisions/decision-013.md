# decision-013 — One Durable Object per browser key on the workers build

- **Status:** accepted
- **Date:** 2026-12-16
- **Work item:** [#14](https://github.com/MadaraUchiha-314/yaah/issues/14) · [design](../specs/issue-14/design.md#why-this-arrangement)

## Decision

On the workers build each browser gets one session object, a Durable Object named `<YAAH_STORE>:<SHA-256 of the browser key>`. It runs that browser's harness and keeps all of that browser's tasks in its own SQLite storage. The browser key is 256 random bits the web chat makes once and sends in `X-Yaah-Browser` on every API request.

## Context

A Worker isolate keeps nothing between requests, so tasks need durable storage, and a deployed Worker URL is public, so one user must not reach another's tasks. A2A calls such as `tasks/get` and `tasks/cancel` carry only a task id. Whatever unit holds a task must be found from the request alone, without a shared index of task ids.

## Alternatives considered

- **One object per context id or per task.** A task-id-only call cannot name the object, so `tasks/get`, `cancel` and `/?attach` would need a lookup table shared by all users.
- **D1, or KV, shared by all users.** Isolation would rest on a filter in every query, and D1 adds a network hop to every step.
- **One object for the whole Worker.** Every user would queue behind one object, and isolation would again be a filter.

## Consequences

- Isolation is structural: another browser's task does not exist in your object, so there is no query to get wrong.
- An object handles one event at a time against one copy of its state, so two requests for one task run in order.
- The server build's SQLite schema and stores are reused unchanged.
- The browser key is a bearer secret. Whoever copies it from the browser's `localStorage` reaches that browser's tasks. Only its digest is used as a name, so it never appears in the dashboard or in logs.
- Clearing the browser's storage loses the way back to its tasks; they stay in the object, unreachable.
