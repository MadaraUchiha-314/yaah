/**
 * Builds the Cloudflare Worker (`bun run build:worker`). Wrangler runs this script itself,
 * as the config's build command, then bundles the Worker.
 *
 * - The composition (`src/compositions/workers.yml`, or the file given as the first
 *   argument) is resolved with the browser build's resolver into a static list of plugin
 *   modules, written to `dist/worker/composition.js` for the Worker to import. A plugin
 *   that does not list the `workers` runtime fails the build, naming the entry and the
 *   module, before anything is deployed.
 * - The web chat, built by `vite.config.ts` in the `workers` mode (its settings screen),
 *   goes into `dist/worker/assets/`, the assets directory of `wrangler.jsonc`, with a
 *   `_headers` file that gives every page its Content-Security-Policy.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

import {
  compositionModuleSource,
  loadBrowserEntries,
  readPrompts,
  resolveBrowserComposition,
  WORKERS_RUNTIME,
} from '../src/browser/build/resolve.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT_DIR = join(ROOT, 'dist', 'worker');

/**
 * The web chat's Content-Security-Policy. Scripts and styles come from the page's own
 * origin only, with no inline code and no `eval`, so an injected script cannot run and read
 * the keys in `localStorage`. The page talks only to its own Worker: model providers are
 * called by the Worker, never by the browser. Images and media also allow `data:`, `blob:`
 * and `https:`, because attachments are `data:` URLs and agent UI may show a remote image.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Cloudflare's `_headers` file: the security headers on every asset the Worker serves. */
const ASSET_HEADERS = `/*
  Content-Security-Policy: ${CONTENT_SECURITY_POLICY}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
`;

async function main(): Promise<void> {
  const composition = process.argv[2] ?? join(ROOT, 'src', 'compositions', 'workers.yml');
  const entries = await resolveBrowserComposition(composition);
  // The declared check: importing each plugin here, on Bun, reads its `runtime` export.
  await loadBrowserEntries(entries, undefined, WORKERS_RUNTIME);
  const prompts = await readPrompts(join(ROOT, 'src', 'prompts'));
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, 'composition.js'), compositionModuleSource(entries, prompts));
  await build({
    configFile: `${ROOT}vite.config.ts`,
    // The web chat's workers mode: the settings screen and the settings headers.
    mode: 'workers',
    logLevel: 'warn',
    build: { outDir: join(OUT_DIR, 'assets') },
  });
  await writeFile(join(OUT_DIR, 'assets', '_headers'), ASSET_HEADERS);
}

try {
  await main();
} catch (error) {
  // The reason is the message; a stack trace of the build script helps nobody.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
