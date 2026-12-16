/**
 * Builds the Cloudflare Worker's assets (`bun run build:worker`): the web chat, built by
 * `vite.config.ts`, into `dist/worker/assets/`, the assets directory of `wrangler.jsonc`.
 * Wrangler runs this script itself, as the config's build command, then bundles the
 * Worker.
 */
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

await build({
  configFile: `${ROOT}vite.config.ts`,
  logLevel: 'warn',
  build: { outDir: `${ROOT}dist/worker/assets` },
});
