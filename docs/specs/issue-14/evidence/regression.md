# T10 — regression of the existing builds

Run on 2026-12-16 at commit 37af172, on macOS.

| Command | Result |
|---------|--------|
| `bun run check` (format, lint, typecheck, tests with coverage) | 1310 pass, 2 fail |
| `bun run build:browser` | pass: `dist/browser/` with 20 plugins, 2326 kB of JavaScript |
| `bun run test:e2e` | run in CI only, see below |

The two `bun run check` failures are the macOS-only skills tests (`/private/var` temp path). This change does not touch the skills code, and both pass on Linux. Locally, `test:e2e` also has a known macOS-only failure in `tui.spec.ts`: macOS `script` lacks the `-qfec` flags.

On Linux, CI ran the whole set on 7d9e51a, the last code commit ([run](https://github.com/MadaraUchiha-314/yaah/actions/runs/49945983341)). All five checks on PR #15 passed: `format · lint · typecheck · test · build` (which also runs `test:e2e`, `test:workers` and `test:e2e:workers`), `tests on Node 22`, `tests on Node 24`, `commitlint` and `Workers Builds: yaah`. Commit 37af172 changes only `tasks.md`.
