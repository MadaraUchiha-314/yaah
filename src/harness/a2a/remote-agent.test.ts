import { describe, expect, test } from 'bun:test';

import { buildAgentCard } from '../../app/api-server/agent-card.ts';
import { connectRemoteAgent } from './remote-agent.ts';

const BASE = 'https://agent.test';

describe('connectRemoteAgent', () => {
  test('fetches the card through the fetch it is given', async () => {
    const urls: string[] = [];
    const card = buildAgentCard({
      name: 'Remote',
      description: 'A remote agent.',
      version: '1.0.0',
      baseUrl: BASE,
      commands: [],
      durable: { mode: 'none', dashboardUrl: null },
    });
    const recording = (input: string | URL | Request): Promise<Response> => {
      urls.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(Response.json(card));
    };
    // Bun's `fetch` type has a `preconnect`; the SDK never calls it.
    const fetch: typeof globalThis.fetch = Object.assign(recording, {
      preconnect: (): void => undefined,
    });
    const agent = await connectRemoteAgent({
      id: 'remote',
      url: `${BASE}/.well-known/agent-card.json`,
      fetch,
    });
    expect(agent.name).toBe('Remote');
    expect(urls).toEqual([`${BASE}/.well-known/agent-card.json`]);
  });
});
