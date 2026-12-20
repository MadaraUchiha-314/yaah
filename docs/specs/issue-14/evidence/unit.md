# T1, T12 — unit tests

Run on 2026-12-16 at commit 37af172, on macOS, with `bun run test:unit`; CI on Linux for 7d9e51a ([run](https://github.com/MadaraUchiha-314/yaah/actions/runs/49945983341), all jobs green).

| Area | Command | Result |
|------|---------|--------|
| Workers rules, headers, guarded fetch, console logger, DO SQL, core plugin (T1) | `bun test src/workers` | 87 pass, 0 fail |
| Settings ↔ TOML round trip, no key in the export (T1, R5.2) | `bun test src/surface/renderer/web/settings` | 9 pass, 0 fail |
| Resolver: a Node-only entry in a Workers composition fails the build, naming entry and module (T12, R1.3) | `bun test src/browser/build/resolve` | 14 pass, 0 fail |
| Whole unit suite | `bun run test:unit` | 815 pass, 1 fail |

The one failure is `scanSkills > a skill that breaks a rule is refused by name and does not stop the others`. It fails on macOS only, because of the `/private/var` temp path. This change does not touch the skills code, and the test passes on the Linux CI run above.

Per-file coverage stays at or above the 90 % line and function threshold in `bunfig.toml`; CI enforces it.
