/**
 * Runs the Worker's tests (`bun run test:workers`) inside the local Workers runtime
 * (workerd), with the bindings that `wrangler.jsonc` declares.
 */
import { fileURLToPath } from 'node:url';

import { cloudflareTest } from '@cloudflare/vitest-plugin';
import type { ViteUserConfig } from 'vitest/config';
import { defineConfig } from 'vitest/config';

const config: ViteUserConfig = defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  resolve: {
    // As `alias` in `wrangler.jsonc`, which this plugin does not read.
    alias: {
      'yaah-workers-composition': fileURLToPath(
        new URL('dist/worker/composition.js', import.meta.url),
      ),
    },
  },
  test: {
    include: ['test/workers/**/*.test.ts'],
    // A file's first call cold-starts workerd and its Durable Objects; on a busy CI
    // runner that alone has passed the 5 s default.
    testTimeout: 30_000,
  },
});

export default config;
