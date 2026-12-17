import { describe, expect, test } from 'bun:test';

import { whenSent } from './http-adapter-wire.ts';

function counter(): { done: () => void; count: () => number } {
  let calls = 0;
  return {
    done: (): void => {
      calls += 1;
    },
    count: (): number => calls,
  };
}

describe('whenSent', () => {
  test('a response without a body is sent at once', () => {
    const { done, count } = counter();
    const response = whenSent(new Response(null, { status: 204 }), done);
    expect(response.status).toBe(204);
    expect(count()).toBe(1);
  });

  test('is told once the body has been read in full, with status and headers kept', async () => {
    const { done, count } = counter();
    const response = whenSent(
      new Response('hello', { status: 201, headers: { 'x-kept': 'yes' } }),
      done,
    );
    expect(count()).toBe(0);
    expect(await response.text()).toBe('hello');
    expect(response.status).toBe(201);
    expect(response.headers.get('x-kept')).toBe('yes');
    expect(count()).toBe(1);
  });

  test('is told when the caller goes away, once', async () => {
    const { done, count } = counter();
    const source = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.enqueue(new TextEncoder().encode('first'));
      },
    });
    const reader = whenSent(new Response(source), done).body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(count()).toBe(1);
  });

  test('is told when the body fails', async () => {
    const { done, count } = counter();
    const source = new ReadableStream<Uint8Array>({
      pull(controller): void {
        controller.error(new Error('broken'));
      },
    });
    let failed = false;
    try {
      await whenSent(new Response(source), done).text();
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(count()).toBe(1);
  });
});
