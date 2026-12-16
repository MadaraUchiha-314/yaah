/**
 * Runs the Worker's tests (`bun run test:workers`) inside the local Workers runtime
 * (workerd), with the bindings that `wrangler.jsonc` declares.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import type { ViteUserConfig } from 'vitest/config';
import { defineConfig } from 'vitest/config';

const config: ViteUserConfig = defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    include: ['test/workers/**/*.test.ts'],
  },
});

export default config;
