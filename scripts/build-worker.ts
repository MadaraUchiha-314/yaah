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
 *   goes into `dist/worker/assets/`, the assets directory of `wrangler.jsonc`.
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
}

try {
  await main();
} catch (error) {
  // The reason is the message; a stack trace of the build script helps nobody.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
