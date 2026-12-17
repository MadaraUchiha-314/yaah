# T4, T5, T9 — end to end on `wrangler dev`

Run on 2026-12-16 at commit 37af172 with `bun run test:e2e:workers` (Playwright, Desktop Chrome, against `wrangler dev` on the local runtime, with a scripted https model provider and the fixture key `sk-test-issue14`). The same step runs in CI ([run](https://github.com/MadaraUchiha-314/yaah/actions/runs/49945983341)).

```
  ✓ first visit opens settings; saved settings make the chat stream; /?attach finds the task
  ✓ saving invalid settings lists every key, inline and in a focused summary
  ✓ forget settings asks first, then clears both entries
  ✓ the access-token dialog asks once, refuses a wrong token, and keeps the right one
  ✓ escape closes the access-token dialog
  ✓ settings are filled in and saved with the keyboard only
  ✓ settings fit a 400 px window, with no motion when reduced motion is asked for
  ✓ settings screenshots and axe, light
  ✓ settings screenshots and axe, dark

  9 passed (3.8s)
```

- **T9:** the two axe tests find no serious or critical violation on the settings screen or the token dialog. The keyboard-only, 400 px and reduced-motion cases are the tests above.
- **T5:** screenshots in [`ui/`](ui/): first visit, errors and saved, each light and dark, and the token dialog at 400 px. I compared them by eye with the locked prototype `design/settings.html`; the differences are listed below.
- **Flow capture:** [`ui/first-visit-flow.webm`](ui/first-visit-flow.webm), the first-visit test recorded by Playwright: settings open, a model is saved, the chat streams, `/?attach` finds the task. It is a WebM, not a GIF: no GIF encoder is installed here. The key typed is the fixture key, in a password field.

Differences from the prototype: no Anthropic address field (the configuration schema has no Anthropic `base_url`); "Back to chat" stays hidden until a model is saved; saving rewrites the TOML, so comments in pasted TOML are lost.
