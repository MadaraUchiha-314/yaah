import { exports } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

describe('the Worker front', () => {
  /**
   * Feature: Cloudflare Workers build
   * Scenario: the root path serves the web chat
   *   Given the Worker with the built web chat as its assets
   *   When a browser requests GET /
   *   Then the Worker answers 200 with the web chat's HTML page
   * Requirement: docs/specs/issue-14/requirements.md R4.1, R1.1
   */
  test('the root path serves the web chat', async () => {
    const response = await exports.default.fetch('https://yaah.example/');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('<title>yaah</title>');
    expect(html).toContain('<div id="root"></div>');
  });
});
