import { describe, expect, test } from 'bun:test';
import { Context } from 'cordis';

import { fakeObjectStorage } from '../../../test/support/object-storage.ts';
import { defaultConfig } from '../../kernel/config.ts';
import { EntityRegistry } from '../../kernel/registry.ts';
import * as core from './core.ts';

describe('workers core plugin', () => {
  test('runs on Workers only', () => {
    expect(core.runtime).toEqual(['workers']);
  });

  test('provides persistence on the object storage and registers the built-in tools', async () => {
    const storage = fakeObjectStorage();
    const ctx = new Context();
    const entities = new EntityRegistry();
    ctx.provide('entities', entities);
    ctx.provide('config', defaultConfig());
    ctx.provide('objectStorage', storage);
    const fiber = await ctx.use(core);

    await ctx.persistence.state.set('t1', 't1/0/s/x', 'x', { n: 1 });
    expect(await ctx.persistence.state.get('t1', 'x')).toEqual({ n: 1 });
    expect(
      storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'state'").toArray(),
    ).toHaveLength(1);
    expect(entities.list('tool').length).toBeGreaterThan(0);

    // Disposing releases the service; the storage, owned by the object, keeps the data.
    await fiber.dispose();
    const again = new Context();
    again.provide('entities', new EntityRegistry());
    again.provide('config', defaultConfig());
    again.provide('objectStorage', storage);
    await again.use(core);
    expect(await again.persistence.state.get('t1', 'x')).toEqual({ n: 1 });
  });
});
