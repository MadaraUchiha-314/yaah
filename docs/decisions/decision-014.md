# decision-014 — On the workers build, settings travel in request headers and are never stored

- **Status:** accepted
- **Date:** 2026-12-16
- **Work item:** [#14](https://github.com/MadaraUchiha-314/yaah/issues/14) · [design](../specs/issue-14/design.md#why-this-arrangement)

## Decision

The web chat sends the user's configuration and keys with every API request, in the `X-Yaah-Config` and `X-Yaah-Credentials` headers (base64url, capped at 32 KiB and 8 KiB). The Worker checks them on every request, starts the harness with them, and keeps them only in that harness's memory. It disposes the harness, and the keys with it, when no request is open and no turn runs. The browser is the only place the settings are kept.

## Context

The operator deploys yaah without putting a model key in Cloudflare, and each user brings their own providers and keys. The keys have to reach the Worker for every model call, yet must never be written to storage, task history, the agent card or a log.

## Alternatives considered

- **A2A message metadata.** Metadata is written to task history, so the keys would be stored with every message.
- **A settings endpoint that stores them** in a Durable Object, KV or D1. That is a stored copy of every user's keys in the operator's account, which the requirements forbid.
- **Cookies.** The browser would send them to every path, assets included, and they add CSRF exposure for no gain over a header.

## Consequences

- Cloudflare holds no user key at rest. Workers invocation logs are off, because they would record the headers, and every console line passes through the redactor.
- The Worker validates the configuration on every request. A harness is reused only while the settings digest is the same; other settings wait for running turns, then restart it.
- A harness restarted after the object goes idle costs CPU on the next request; whether that fits the Free plan is not yet measured.
- Settings ride on every request, up to about 40 KiB of headers.
- Background work without a request is not possible, since the Worker has no key between requests: an interrupted task resumes on the user's next request.
