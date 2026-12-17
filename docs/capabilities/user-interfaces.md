# Capability: User interfaces: the terminal chat and the web chat

> Two chats that talk to a harness the way any A2A client does, and can share a task.

## What it is

Both chats are built on one session (`HarnessSession`, the A2A SDK client) and one view of a task (`TaskView`); each only draws that view. A third party can build another the same way and prove it with `rendererContract`.

## Current behaviour

- Both chats SHALL show the task's state in words (never by colour alone), the transcript as it streams, each tool call with its outcome, and a question from the agent as a distinct, labelled block.
- Both SHALL offer completing and cancelling the open task, and, WHEN the harness runs on Temporal, a link to the task's workflow.
- WHILE the typed text starts with `/` and names a command the harness lists THEN the chat SHALL mark it as a command; a command's reply is shown as a note and never reaches the model.
- WHEN the agent sends A2UI from the basic catalog THEN the web chat SHALL render it with the official renderer and the terminal chat SHALL draw it as text with focusable controls; a user's action is sent back to the agent.
- IF an A2UI surface names a component outside the catalog, or is malformed, THEN the chat SHALL show a textual fallback and render nothing else of it. The web chat allows only `https:` (and `data:image/` for images) in links and media, and never injects agent text as HTML.
- The terminal chat SHALL remove control and escape sequences from everything it prints, SHALL never draw taller than the terminal (the latest lines stay visible), and SHALL restore the terminal on exit. WHEN output is not a terminal or `NO_COLOR` is set THEN it SHALL print plain lines and read lines.
- WHEN opened with `yaah tui --url <harness> --attach`, or the web chat with `/?attach`, THEN the chat SHALL take up the task that is already open on the harness. A chat SHALL show what another surface does on its task while it is not in a turn of its own.
- The web chat SHALL honour a request for reduced motion (no transitions or animations), follow the system's light or dark theme, work down to 400 px wide, be operable by keyboard alone, and have no serious or critical axe violation (WCAG 2.1 A and AA).
- The web chat is served by the harness at `/` in the `server` composition; `yaah` opens the terminal chat against its own harness over HTTP.
- On the workers build the web chat is served by the Worker at `/` and talks to its own origin. It SHALL offer a **Settings** screen: a form generated from the configuration schema (model, providers and keys first, then MCP servers, sub-agents, limits, compaction, inbox and speech) and a TOML view of the same document, which imports by paste and exports without keys.
- The Settings screen, the settings headers and the access-token dialog exist only in the web chat that `build:worker` builds (Vite mode `workers`). The web chat that `yaah serve` and the browser build ship is unchanged. Settings the Worker cannot apply, such as `overrides` and `[server]`, are edited in the TOML view only.
- WHEN the user saves settings THEN the web chat SHALL validate them with the configuration schema and the workers rules, and SHALL show each invalid key inline and in a summary that takes focus.
- The web chat SHALL keep the configuration and the keys in `localStorage`, as two entries, and SHALL offer **Forget settings**, which clears both. WHILE no model is configured, it SHALL open Settings instead of sending a message.
- The web chat SHALL send `X-Yaah-Browser` (a browser key made once with `crypto.getRandomValues`), `X-Yaah-Config` and `X-Yaah-Credentials` with every API request.
- WHEN the Worker answers `auth.token` THEN the web chat SHALL ask for the access token in a one-field dialog, keep it in `sessionStorage`, and retry the request.

## Design

- [design.md — Surfaces and renderers](../specs/issue-3/design.md#surfaces-and-renderers); prototypes: [`design/web-chat.html`](../specs/issue-3/design/web-chat.html), [`design/tui.html`](../specs/issue-3/design/tui.html)
- Pictures of every state: [`evidence/ui/`](../specs/issue-3/evidence/ui/)
- Workers settings and token dialog: [issue-14 design.md — UI/UX design](../specs/issue-14/design.md#uiux-design); prototype: [`design/settings.html`](../specs/issue-14/design/settings.html)
- Known gaps: agent text is plain text (no markdown); the terminal chat has no scrollback of its own and no interrupt key.

## History

| Work item | What changed                                                      | Links                                                                                                                              |
| --------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| issue-3   | Introduced.                                                       | [spec](../specs/issue-3/), [decision-009](../decisions/decision-009.md), [decision-010](../decisions/decision-010.md), PR #12, #13 |
| issue-14  | The settings screen and access-token dialog on the workers build. | [spec](../specs/issue-14/), [decision-014](../decisions/decision-014.md), PR #15                                                   |
