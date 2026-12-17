/**
 * End-to-end tests of the workers build (`bun run test:e2e:workers`): the web chat served
 * by `wrangler dev` on the local Workers runtime, with a scripted model provider over
 * https (`test/e2e/web-workers-serve.ts`). No Cloudflare account is used.
 */
import type { PlaywrightTestConfig } from '@playwright/test';
import { defineConfig, devices } from '@playwright/test';

import { WORKER_URL } from './test/e2e/web-workers-fixtures.ts';

const config: PlaywrightTestConfig = defineConfig({
  testDir: 'test/e2e',
  testMatch: 'web-workers*.spec.ts',
  outputDir: 'test-results/workers',
  // One Worker, one browser key per page: the specs may run side by side.
  fullyParallel: true,
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { ...devices['Desktop Chrome'], baseURL: WORKER_URL, trace: 'retain-on-failure' },
  webServer: {
    // Wrangler runs `bun run build:worker` itself, the config's build command.
    command: 'bun run test/e2e/web-workers-serve.ts',
    url: WORKER_URL,
    timeout: 240_000,
    reuseExistingServer: process.env['CI'] === undefined,
    stdout: 'pipe',
  },
});

export default config;
