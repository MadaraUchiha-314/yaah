/**
 * The web chat on the workers build (`bun run test:e2e:workers`): served by `wrangler dev`,
 * configured from its settings screen, answering through the scripted provider of
 * `web-workers-serve.ts`. Screenshots of the settings screen and the token dialog are
 * written to `docs/specs/issue-14/evidence/ui/` on every run.
 */
import { fileURLToPath } from 'node:url';

import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { t } from '../../src/kernel/strings.ts';
import { expectState, input, say } from './web-pages.ts';
import { E2E_ACCESS_TOKEN, KEY, SCRIPTED_TOML } from './web-workers-fixtures.ts';

const EVIDENCE = fileURLToPath(new URL('../../docs/specs/issue-14/evidence/ui/', import.meta.url));
const REPLY = 'Hello from the scripted model on Workers.';
/** A configuration with three faults: an http URL, a stdio MCP server, a limit below 1. */
const FAULTY_TOML = `[model]
llm = "scripted/m"

[[providers.compatible]]
id = "my-proxy"
base_url = "http://llm.example.com/v1"
api_key_env = "PROXY_KEY"

[[mcp.servers]]
id = "files"
transport = "stdio"
command = "npx @mcp/files"

[limits]
max_iterations = 0
`;

/**
 * Every test runs under the Content-Security-Policy that `build:worker` writes, and fails if
 * the browser reports that it blocked anything: the page must work with that policy.
 */
const cspViolations = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const seen: string[] = [];
  cspViolations.set(page, seen);
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) {
      seen.push(message.text());
    }
  });
});
test.afterEach(({ page }) => {
  expect(cspViolations.get(page) ?? []).toEqual([]);
});

/** The axe findings that fail the build: WCAG 2.1 A and AA rules, serious or critical. */
async function blockingViolations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`,
    );
}

/** Opens the web chat in a fresh browser; with `token`, the access token is already known. */
async function visit(page: Page, path = '/', token = true): Promise<void> {
  if (token) {
    await page.addInitScript((value: string) => {
      sessionStorage.setItem('yaah.access-token', value);
    }, E2E_ACCESS_TOKEN);
  }
  const response = await page.goto(path);
  // The page under test runs under the policy the afterEach check relies on.
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
}

const heading = (page: Page): Locator =>
  page.getByRole('heading', { name: t('web.settings.title') });
const button = (page: Page, key: string): Locator =>
  page.getByRole('button', { name: t(key), exact: true });
const tab = (page: Page, key: 'form' | 'toml'): Locator =>
  page.getByRole('tab', { name: t(`web.settings.tab.${key}`) });
const keyField = (page: Page, name: string): Locator =>
  page.getByLabel(name, { exact: false }).and(page.locator('input'));

/** Pastes `toml` into the TOML view and goes back to the form. */
async function paste(page: Page, toml: string): Promise<void> {
  await tab(page, 'toml').click();
  await page.getByRole('textbox', { name: /config\.toml/u }).fill(toml);
  await tab(page, 'form').click();
}

/** From the first-visit settings: the scripted provider and its key, saved. */
async function configure(page: Page): Promise<void> {
  await expect(heading(page)).toBeVisible();
  await paste(page, SCRIPTED_TOML);
  await keyField(page, 'SCRIPTED_KEY').fill(KEY);
  await button(page, 'web.settings.save').click();
  await expect(page.getByText(t('web.settings.saved'))).toBeVisible();
}

/** Presses Tab until `target` has the focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 80; presses += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one key press at a time
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${String(target)}.`);
}

/**
 * Feature: Workers build
 * Scenario: The web chat loads from the Worker, is configured, and a message streams
 *   Given a browser that has never opened the deployment
 *   When it opens the web chat, the settings screen opens with a notice
 *   And the user pastes a configuration, adds the key and saves
 *   Then every API request carries the browser key, the configuration and the named key
 *   And a message sent from the chat streams its answer
 *   And after a reload with /?attach the task is taken up again
 * Requirement: docs/specs/issue-14/requirements.md R4.1–R4.4, R5.1, R5.2, R5.5, R5.7
 */
test('first visit opens settings; saved settings make the chat stream; /?attach finds the task', async ({
  page,
}) => {
  const sent: Record<string, string>[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/a2a')) {
      sent.push(request.headers());
    }
  });
  await visit(page);
  await expect(page.getByText(t('web.settings.first'))).toBeVisible();
  await configure(page);
  await button(page, 'web.settings.back').click();
  await expect(input(page)).toBeVisible();
  await say(page, 'Hello?');
  await expect(page.locator('[data-slot="answer"]')).toContainText(REPLY);
  await expectState(page, 'awaiting-next-interaction');

  expect(sent.length).toBeGreaterThan(0);
  for (const headers of sent) {
    expect(headers['x-yaah-browser']).toMatch(/^[\w-]{43}$/u);
    expect(headers['x-yaah-config']).toBeDefined();
    const credentials = Buffer.from(headers['x-yaah-credentials'] ?? '', 'base64url').toString();
    expect(JSON.parse(credentials)).toEqual({ SCRIPTED_KEY: KEY });
  }

  await page.goto('/?attach');
  await expect(page.locator('[data-slot="user-message"]')).toHaveText('Hello?');
  await expect(page.locator('[data-slot="answer"]')).toContainText(REPLY);
});

/**
 * Feature: Workers build
 * Scenario: Saving invalid settings names every key at fault
 *   Given the settings screen
 *   When the user saves a configuration with an http URL, a stdio MCP server and a limit of 0
 *   Then a summary takes the focus and lists the three keys, each linked to its field
 *   And each field shows its error inline
 *   And nothing is stored
 * Requirement: docs/specs/issue-14/requirements.md R5.3, R5.6
 */
test('saving invalid settings lists every key, inline and in a focused summary', async ({
  page,
}) => {
  await visit(page);
  await paste(page, FAULTY_TOML);
  await button(page, 'web.settings.save').click();
  const summary = page.locator('[data-slot="error-summary"]');
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('listitem')).toHaveText([
    /^limits\.max_iterations: /u,
    `mcp.servers.0.command: ${t('web.settings.issue.stdio')}`,
    `providers.compatible.0.base_url: ${t('web.settings.issue.url-refused')}`,
  ]);
  const url = page.locator('#cfg-providers-compatible-0-base_url');
  await expect(url).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cfg-providers-compatible-0-base_url-err')).toHaveText(
    t('web.settings.issue.url-refused'),
  );
  await summary.getByRole('link', { name: 'mcp.servers.0.command' }).click();
  await expect(page.locator('#cfg-mcp-servers-0-command')).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('yaah.settings.config'))).toBeNull();
  expect(await blockingViolations(page)).toEqual([]);
});

/**
 * Feature: Workers build
 * Scenario: Forget settings clears this browser's configuration and keys
 *   Given saved settings
 *   When the user chooses Forget settings, closes the dialog with Escape, then confirms
 *   Then both stored entries are gone and the first-visit notice is back
 * Requirement: docs/specs/issue-14/requirements.md R5.4
 */
test('forget settings asks first, then clears both entries', async ({ page }) => {
  await visit(page);
  await configure(page);
  await button(page, 'web.settings.forget').click();
  const dialog = page.getByRole('dialog', { name: t('web.settings.forget.title') });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('yaah.settings.config'))).not.toBeNull();
  await button(page, 'web.settings.forget').click();
  await dialog.getByRole('button', { name: t('web.settings.forget.confirm') }).click();
  await expect(page.getByText(t('web.settings.first'))).toBeVisible();
  const stored = await page.evaluate(() => [
    localStorage.getItem('yaah.settings.config'),
    localStorage.getItem('yaah.settings.keys'),
  ]);
  expect(stored).toEqual([null, null]);
});

/**
 * Feature: Workers build
 * Scenario: The access token is asked for once, and a wrong one is refused
 *   Given a Worker with YAAH_ACCESS_TOKEN set, and a browser session without the token
 *   When the chat first calls the API, a dialog asks for the token, holding the focus
 *   And a wrong token is answered "not accepted"
 *   And the right token opens the chat, and is kept for the session
 * Requirement: docs/specs/issue-14/requirements.md R6.4
 */
test('the access-token dialog asks once, refuses a wrong token, and keeps the right one', async ({
  page,
}) => {
  await visit(page, '/', false);
  await configure(page);
  const dialog = page.getByRole('dialog', { name: t('web.token.title') });
  await expect(dialog).toBeVisible();
  const field = dialog.getByLabel(t('web.token.label'));
  await expect(field).toBeFocused();
  // The focus stays in the dialog.
  for (let presses = 0; presses < 4; presses += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one key press at a time
    await page.keyboard.press('Tab');
    // oxlint-disable-next-line no-await-in-loop -- as above
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await field.fill('wrong-token');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText(t('web.token.rejected'))).toBeVisible();
  expect(await blockingViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 400, height: 760 });
  await page.screenshot({ path: `${EVIDENCE}access-token-400px.png` });
  await field.fill(E2E_ACCESS_TOKEN);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await button(page, 'web.settings.back').click();
  await expect(input(page)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('yaah.access-token'))).toBe(
    E2E_ACCESS_TOKEN,
  );
});

/**
 * Feature: Workers build
 * Scenario: Escape closes the access-token dialog
 *   Given the token dialog open
 *   When the user presses Escape
 *   Then the dialog closes and the chat says it cannot reach the harness, offering Settings
 * Requirement: docs/specs/issue-14/requirements.md R6.4
 */
test('escape closes the access-token dialog', async ({ page }) => {
  await visit(page, '/', false);
  await configure(page);
  const dialog = page.getByRole('dialog', { name: t('web.token.title') });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await button(page, 'web.settings.back').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(button(page, 'web.settings.open')).toBeVisible();
});

/**
 * Feature: Workers build
 * Scenario: Settings can be filled in and saved with the keyboard alone
 *   Given the first-visit settings and no pointer
 *   When the user tabs to each field, types, adds a provider and saves with Enter
 *   Then the settings are saved
 * Requirement: docs/specs/issue-14/requirements.md NFR (accessibility)
 */
test('settings are filled in and saved with the keyboard only', async ({ page }) => {
  await visit(page);
  await expect(heading(page)).toBeVisible();
  await tabTo(page, page.locator('#cfg-model-llm'));
  await page.keyboard.type('scripted/m');
  await tabTo(page, button(page, 'web.settings.providers.add'));
  await page.keyboard.press('Enter');
  for (const [field, text] of [
    ['id', 'scripted'],
    ['base_url', 'https://127.0.0.1:9788/v1'],
    ['api_key_env', 'SCRIPTED_KEY'],
    ['models', 'm'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one field at a time
    await tabTo(page, page.locator(`#cfg-providers-compatible-0-${field}`));
    // oxlint-disable-next-line no-await-in-loop -- as above
    await page.keyboard.type(text);
  }
  await tabTo(page, page.locator('#key-SCRIPTED_KEY'));
  await page.keyboard.type(KEY);
  await tabTo(page, button(page, 'web.settings.save'));
  await page.keyboard.press('Enter');
  await expect(page.getByText(t('web.settings.saved'))).toBeVisible();
  await expect(heading(page)).toBeFocused();
});

/**
 * Feature: Workers build
 * Scenario: The settings screen fits 400 px and moves nothing under reduced motion
 * Requirement: docs/specs/issue-14/requirements.md NFR (accessibility)
 */
test('settings fit a 400 px window, with no motion when reduced motion is asked for', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 760 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit(page);
  await expect(heading(page)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  const trigger = page.getByRole('button', { name: t('web.settings.section.limits') });
  await trigger.click();
  const duration = await trigger
    .locator('svg')
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(duration).toBe('0s');
  expect(await blockingViolations(page)).toEqual([]);
});

for (const scheme of ['light', 'dark'] as const) {
  /**
   * Feature: Workers build
   * Scenario: The settings screen in each of the prototype's states (evidence)
   * Requirement: docs/specs/issue-14/requirements.md R5.1; design.md UI/UX design
   */
  test(`settings screenshots and axe, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await visit(page);
    await expect(heading(page)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.screenshot({
      path: `${EVIDENCE}settings-first-visit-${scheme}.png`,
      fullPage: true,
    });
    await paste(page, FAULTY_TOML);
    await button(page, 'web.settings.save').click();
    await expect(page.locator('[data-slot="error-summary"]')).toBeFocused();
    expect(await blockingViolations(page)).toEqual([]);
    await page.screenshot({ path: `${EVIDENCE}settings-errors-${scheme}.png`, fullPage: true });
    await paste(page, SCRIPTED_TOML);
    await keyField(page, 'SCRIPTED_KEY').fill(KEY);
    await button(page, 'web.settings.save').click();
    await expect(page.getByText(t('web.settings.saved'))).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.screenshot({ path: `${EVIDENCE}settings-saved-${scheme}.png`, fullPage: true });
  });
}
