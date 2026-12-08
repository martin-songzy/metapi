import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

type DbModule = typeof import('../../db/index.js');

describe('sites batch routes', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let dataDir = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'metapi-sites-batch-'));
    process.env.DATA_DIR = dataDir;

    await import('../../db/migrate.js');
    const dbModule = await import('../../db/index.js');
    const routesModule = await import('./sites.js');
    db = dbModule.db;
    schema = dbModule.schema;

    app = Fastify();
    await app.register(routesModule.sitesRoutes);
  });

  beforeEach(async () => {
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    await db.delete(schema.settings).run();
    await db.insert(schema.settings).values({
      key: 'proxy_pool_v1',
      value: JSON.stringify([{ id: 'px_hk', name: '香港', url: 'socks5://127.0.0.1:1080' }]),
    }).run();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.DATA_DIR;
  });

  it.each(['single', 'batch'] as const)('cleans only deleted site probe headers on %s deletion', async (mode) => {
    const headersService = await import('../../services/modelProbeHeadersService.js');
    await db.insert(schema.sites).values([1, 2, 3].map((id) => ({
      id, name: `site-${id}`, url: `https://site-${id}.example.com`, platform: 'new-api',
    }))).run();
    for (const id of [1, 2, 3]) {
      await headersService.saveModelProbeHeaders(id, { authorization: `secret-${id}` });
    }
    const response = mode === 'single'
      ? await app.inject({ method: 'DELETE', url: '/api/sites/1' })
      : await app.inject({ method: 'POST', url: '/api/sites/batch', payload: { ids: [1, 2, 999], action: 'delete' } });
    expect(response.statusCode).toBe(200);
    if (mode === 'batch') {
      expect(response.json()).toMatchObject({ successIds: [1, 2], failedItems: [{ id: 999, message: 'Site not found' }] });
    }
    expect(await headersService.loadModelProbeHeaders(1)).toEqual({});
    expect(await headersService.loadModelProbeHeaders(2)).toEqual(mode === 'batch' ? {} : { authorization: 'secret-2' });
    expect(await headersService.loadModelProbeHeaders(3)).toEqual({ authorization: 'secret-3' });
    const settings = await db.select().from(schema.settings).all();
    expect(settings.map((row) => row.key)).not.toContain('model_probe_headers_v1:1');
    if (mode === 'batch') expect(settings.map((row) => row.key)).not.toContain('model_probe_headers_v1:2');
    expect(settings.map((row) => row.key)).toContain('proxy_pool_v1');
    expect((await db.select().from(schema.sites).all()).map((row) => row.id)).toEqual(mode === 'batch' ? [3] : [2, 3]);
  });

  it.each(['single', 'batch'] as const)('rolls back %s site deletion if credential cleanup fails', async (mode) => {
    const headersService = await import('../../services/modelProbeHeadersService.js');
    await db.insert(schema.sites).values({
      id: 1, name: 'site-1', url: 'https://site-1.example.com', platform: 'new-api',
    }).run();
    await headersService.saveModelProbeHeaders(1, { authorization: 'secret' });
    const cleanup = vi.spyOn(headersService, 'deleteModelProbeHeaders').mockRejectedValueOnce(new Error('cleanup failed'));
    try {
      const response = mode === 'single'
        ? await app.inject({ method: 'DELETE', url: '/api/sites/1' })
        : await app.inject({ method: 'POST', url: '/api/sites/batch', payload: { ids: [1], action: 'delete' } });
      if (mode === 'single') expect(response.statusCode).toBe(500);
      else expect(response.json()).toMatchObject({ successIds: [], failedItems: [{ id: 1, message: 'cleanup failed' }] });
      expect((await db.select().from(schema.sites).all()).map((row) => row.id)).toEqual([1]);
      expect(await headersService.loadModelProbeHeaders(1)).toEqual({ authorization: 'secret' });
    } finally {
      cleanup.mockRestore();
    }
  });

  it('sets the proxy reference for selected sites and reports failures', async () => {
    await db.insert(schema.sites).values([
      {
        id: 1,
        name: 'site-1',
        url: 'https://site-1.example.com',
        platform: 'new-api',
        proxyRef: null,
      },
      {
        id: 2,
        name: 'site-2',
        url: 'https://site-2.example.com',
        platform: 'new-api',
        proxyRef: null,
      },
    ]).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: [1, 2, 999],
        action: 'setProxyRef',
        proxyRef: 'px_hk',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      successIds?: number[];
      failedItems?: Array<{ id: number; message: string }>;
    };
    expect(body.successIds).toEqual([1, 2]);
    expect(body.failedItems).toHaveLength(1);
    expect(body.failedItems?.[0]?.id).toBe(999);

    const rows = await db.select().from(schema.sites).all();
    expect(rows.every((row) => row.proxyRef === 'px_hk')).toBe(true);
  });

  /**
   * A batch action with no target is a mistake, not a no-op.
   *
   * Defaulting an absent `proxyRef` to null would silently unproxy every selected
   * site, which is the most damaging thing this endpoint can do by accident.
   */
  it('rejects setProxyRef when the payload carries no reference', async () => {
    await db.insert(schema.sites).values({
      id: 1,
      name: 'site-1',
      url: 'https://site-1.example.com',
      platform: 'new-api',
      proxyRef: 'px_hk',
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: [1],
        action: 'setProxyRef',
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('proxyRef is required');

    const rows = await db.select().from(schema.sites).all();
    expect(rows[0]?.proxyRef).toBe('px_hk');
  });

  it('rejects setProxyRef when the reference is not in the pool', async () => {
    await db.insert(schema.sites).values({
      id: 1,
      name: 'site-1',
      url: 'https://site-1.example.com',
      platform: 'new-api',
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: [1],
        action: 'setProxyRef',
        proxyRef: 'px_gone',
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('Unknown proxyRef');
  });

  it('clears the proxy reference for selected sites when given an explicit null', async () => {
    await db.insert(schema.sites).values({
      id: 1,
      name: 'site-1',
      url: 'https://site-1.example.com',
      platform: 'new-api',
      proxyRef: 'px_hk',
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: [1],
        action: 'setProxyRef',
        proxyRef: null,
      },
    });

    expect(response.statusCode).toBe(200);
    const rows = await db.select().from(schema.sites).all();
    expect(rows[0]?.proxyRef).toBeNull();
  });

  it('rejects invalid sites batch action', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: [1],
        action: 'nope',
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('action');
  });

  it('rejects non-number site ids at the route boundary', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sites/batch',
      payload: {
        ids: ['1'],
        action: 'enable',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      message: 'Invalid ids. Expected number[].',
    });
  });
});

