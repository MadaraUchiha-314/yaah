# Capability: The A2A API and its limits

> How clients reach the harness, and what stands between the network and a model call.

## What it is

The harness is an A2A 1.0 server built on the official SDK: an agent card, JSON-RPC at `/a2a` and HTTP+JSON at `/a2a/rest`. It has **no authentication** in this version; the measures below bound the exposure.

## Current behaviour

- The system SHALL serve the agent card at `/.well-known/agent-card.json`, listing its extensions, commands and the durable-execution mode.
- WHEN no host is configured THEN the system SHALL listen on loopback only; WHEN another address is configured THEN it SHALL say at start that the API is unauthenticated and where it listens.
- IF a request carries an `Origin` that is neither the harness's own nor in `server.allowed_origins` THEN the system SHALL reject it.
- IF a request's `Host` names neither the listener (its bound host and port; on loopback or a wildcard bind, `localhost`, `127.0.0.1` or `[::1]` with that port; on a wildcard bind, also any IP address) nor a host in `server.allowed_origins` THEN the system SHALL reject it, so a page whose name was rebound to the harness's address cannot drive it. Host names are compared in any case, and a `Host` without a port names port 80.
- IF a request exceeds the limits on body size, part count or part size, or its caller has `limits.max_open_tasks_per_caller` open tasks or has had `limits.max_requests_per_minute` requests accepted in the last minute (over both bindings together), THEN the system SHALL reject it before any model is called. A rejected request does not count against the caller's minute. Part size is measured in UTF-8 bytes, text parts included, and a new-task request holds its open-task slot from the guard until its task exists, so concurrent requests cannot pass the limit together.
- WHEN `server.trust_proxy` is set THEN the system SHALL count a request against the `X-Forwarded-For` entry appended by the outermost trusted proxy — the address that proxy saw — never one the client wrote. `trust_proxy` is `true` (one proxy: the last entry), a hop count (`2` behind two proxies), or the proxies' addresses and subnets (`["10.0.0.0/8"]`).
- WHEN a heartbeat fires (every `heartbeat.interval_ms`) THEN the system SHALL hand inbox items no run has taken back to their tasks, and SHALL emit `task/stalled` once for each working task with no progress for `heartbeat.stalled_after_ms`.
- IF a message has no text, file, data or lifecycle action THEN the system SHALL refuse it before a task is created.
- WHEN a message arrives for a task that is still working THEN its call SHALL get a well-formed stream of its own.
- The system SHALL redact registered credentials from every error returned to a caller.

### On the workers build

The same API and limits, enforced by the Worker's front and its admission object ([the workers build](workers-build.md)).

- WHERE the operator sets the secret `YAAH_ACCESS_TOKEN`, the Worker SHALL require `Authorization: Bearer <token>` on every API request, compared in constant time, before any object is called. WHERE it is not set, the API is open to anyone who brings their own keys.
- The Worker SHALL count a caller by `CF-Connecting-IP` only; `X-Forwarded-For` is ignored. The per-caller counts are shared across every Worker isolate.
- The per-caller limits SHALL be the lower of the operator's (`YAAH_MAX_REQUESTS_PER_MINUTE`, `YAAH_MAX_OPEN_TASKS_PER_CALLER`) and the user's configuration. Origins allowed besides the Worker's own come from `YAAH_ALLOWED_ORIGINS`.
- IF the Worker cannot count a request THEN it SHALL refuse it with 503, never let it through.
- A request SHALL reach only the session object its own browser key names, so a caller cannot read, attach to or cancel another browser's task.
- Each refusal is plain JSON, `{ code, message }`, with no stack trace and no header value:

| Code                        | HTTP     | When                                                                                                                                               |
| --------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.origin-rejected`    | 403      | the `Origin` is neither the Worker's own nor in `YAAH_ALLOWED_ORIGINS`                                                                             |
| `auth.token`                | 401      | `YAAH_ACCESS_TOKEN` is set and the token is missing or wrong                                                                                       |
| `request.no-client-address` | 400      | the request has no `CF-Connecting-IP`                                                                                                              |
| `request.no-browser-key`    | 400      | `X-Yaah-Browser` is missing or not a 256-bit base64url key                                                                                         |
| `request.header-too-large`  | 413      | a settings header is over its cap                                                                                                                  |
| `request.bad-config`        | 400      | `X-Yaah-Config` is not base64url-encoded UTF-8                                                                                                     |
| `request.bad-credentials`   | 400      | `X-Yaah-Credentials` is not a base64url JSON object of names to text values                                                                        |
| `server.limit.*`            | 413, 429 | body, part count or part size over the limit; requests per minute or open tasks over it                                                            |
| `admission.unavailable`     | 503      | the admission object cannot be reached                                                                                                             |
| `config.*`                  | 400      | the configuration fails the schema, naming the key                                                                                                 |
| `config.not-on-workers`     | 400      | a setting cannot apply on Workers, naming the key                                                                                                  |
| `config.url-refused`        | 400      | a URL setting is not `https:` or is the Worker's own origin, naming the key; also an outbound call refused by the guarded fetch, naming the origin |
| `fetch.redirected`          | —        | an outbound call was redirected and its caller asked not to follow redirects                                                                       |
| `fetch.too-many-redirects`  | —        | an outbound call was redirected more than 5 times                                                                                                  |

The `fetch.*` codes and an outbound `config.url-refused` are raised inside the harness, so they reach the caller as the error of the step that made the call.

## Design

- [Architecture — security posture](../architecture/architecture.md#security-posture)
- [requirements.md — Security considerations](../specs/issue-3/requirements.md#security-considerations), [design.md — Security design](../specs/issue-3/design.md#security-design)
- Workers: [Architecture — the workers build](../architecture/workers.md), [issue-14 design.md — Security design](../specs/issue-14/design.md#security-design)

## History

| Work item | What changed                                                               | Links                                                                                                                             |
| --------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| issue-3   | Introduced.                                                                | [spec](../specs/issue-3/), [decision-004](../decisions/decision-004.md), [decision-012](../decisions/decision-012.md), PR #9, #13 |
| issue-14  | The workers build: optional access token, admission object, refusal codes. | [spec](../specs/issue-14/), [decision-013](../decisions/decision-013.md), [decision-015](../decisions/decision-015.md), PR #15    |
