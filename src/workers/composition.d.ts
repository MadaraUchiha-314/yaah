/**
 * The workers composition, resolved by `bun run build:worker` into
 * `dist/worker/composition.js`. Wrangler (`alias` in `wrangler.jsonc`) and the Workers
 * tests (`vitest.workers.config.ts`) map this name to that file; it is declared here so
 * the Worker type-checks before anything is built.
 */
declare module 'yaah-workers-composition' {
  // oxlint-disable-next-line typescript/consistent-type-imports -- an ambient module cannot import a relative path
  export const composition: import('../browser/harness.ts').BrowserComposition;
}
