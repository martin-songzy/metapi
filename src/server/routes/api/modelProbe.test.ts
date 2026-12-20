import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

/**
 * Route-level contract for the active model probe API.
 *
 * Only the three run-service entry points are mocked; every constant stays real
 * so the redaction-coverage test below is checked against the canonical
 * `MODEL_PROBE_UPSTREAM_TEXT_FIELDS` list rather than a copy invented here.
 */
const {
  previewActiveModelProbeMock,
  queueActiveModelProbeMock,
  listActiveModelProbeResultsMock,
  requestActiveModelProbeCancellationMock,
} = vi.hoisted(() => ({
  previewActiveModelProbeMock: vi.fn(),
  queueActiveModelProbeMock: vi.fn(),
  listActiveModelProbeResultsMock: vi.fn(),
  requestActiveModelProbeCancellationMock: vi.fn(),
}));

vi.mock('../../services/modelProbeRunService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/modelProbeRunService.js')>();
  return {
    ...actual,
    previewActiveModelProbe: previewActiveModelProbeMock,
    queueActiveModelProbe: queueActiveModelProbeMock,
    listActiveModelProbeResults: listActiveModelProbeResultsMock,
    requestActiveModelProbeCancellation: requestActiveModelProbeCancellationMock,
  };
});

type ConfigModule = typeof import('../../config.js');
type DbModule = typeof import('../../db/index.js');
type RunServiceModule = typeof import('../../services/modelProbeRunService.js');
type BackgroundTaskModule = typeof import('../../services/backgroundTaskService.js');
type ApiServiceModule = typeof import('../../services/modelProbeApiService.js');
type ConfigServiceModule = typeof import('../../services/modelProbeConfigService.js');

const CREDENTIAL = 'sk-live-secret-credential-value-0001';

function emptyPreview(overrides: Record<string, unknown> = {}) {
  return {
    sites: [],
    totalModels: 0,
    invalidPatterns: [],
    skipped: [],
    exceedsRunLimit: false,
    ...overrides,
  };
}

describe('model probe API routes', () => {
  let app: FastifyInstance;
  let config: ConfigModule['config'];
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let runService: RunServiceModule;
  let tasks: BackgroundTaskModule;
  let apiService: ApiServiceModule;
  let configService: ConfigServiceModule;
  let updateCenterRoutes: (app: FastifyInstance) => Promise<void>;
  let dataDir = '';
  let siteId = 0;
  let previousRoutingEnabled = false;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'metapi-model-probe-routes-'));
    process.env.DATA_DIR = dataDir;

    await import('../../db/migrate.js');
    const dbModule = await import('../../db/index.js');
    const configModule = await import('../../config.js');
    const modelProbeRoutesModule = await import('./modelProbe.js');
    const taskRoutesModule = await import('./tasks.js');
    const updateCenterRoutesModule = await import('./updateCenter.js');
    updateCenterRoutes = updateCenterRoutesModule.updateCenterRoutes;
    runService = await import('../../services/modelProbeRunService.js');
    tasks = await import('../../services/backgroundTaskService.js');
    apiService = await import('../../services/modelProbeApiService.js');
    configService = await import('../../services/modelProbeConfigService.js');

    db = dbModule.db;
    schema = dbModule.schema;
    config = configModule.config;
    previousRoutingEnabled = config.proxyRoutingEnabled;

    app = Fastify();
    await app.register(modelProbeRoutesModule.modelProbeRoutes);
    await app.register(taskRoutesModule.taskRoutes);
    await app.register(updateCenterRoutesModule.updateCenterRoutes);
    await app.ready();
  }, 60_000);

  beforeEach(async () => {
    await db.delete(schema.settings).run();
    await db.delete(schema.sites).run();
    const inserted = await db.insert(schema.sites).values({
      name: '主站',
      url: 'https://relay.example.com',
      platform: 'new-api',
      apiKey: 'site-api-key-should-never-be-served',
    }).returning({ id: schema.sites.id }).get();
    siteId = inserted.id;
    await db.insert(schema.accounts).values({
      siteId,
      username: 'probe-account',
      accessToken: '',
      apiToken: 'probe-account-key',
    }).run();

    previewActiveModelProbeMock.mockReset();
    queueActiveModelProbeMock.mockReset();
    listActiveModelProbeResultsMock.mockReset();
    requestActiveModelProbeCancellationMock.mockReset();
    previewActiveModelProbeMock.mockResolvedValue(emptyPreview());
    listActiveModelProbeResultsMock.mockResolvedValue({ items: [], total: 0 });
    tasks.__resetBackgroundTasksForTests();
    config.proxyRoutingEnabled = previousRoutingEnabled;
  });

  afterAll(async () => {
    config.proxyRoutingEnabled = previousRoutingEnabled;
    tasks.__resetBackgroundTasksForTests();
    await app.close();
    // Windows keeps the SQLite file handle briefly after close; a failed temp-dir
    // cleanup must not fail an otherwise green suite.
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {}
    delete process.env.DATA_DIR;
  });

  describe('GET /api/model-probe/config', () => {
    it('returns the normalized config plus the limits the UI needs to render bounds', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/model-probe/config' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        success: boolean;
        config: {
          siteConcurrency: number;
          modelConcurrency: number;
          modelListTimeoutSec: number;
          timeoutMs: number;
          interestPatterns: string[];
          syncToRouting: boolean;
        };
        limits: {
          minSiteConcurrency: number;
          maxSiteConcurrency: number;
          minModelConcurrency: number;
          maxModelConcurrency: number;
          minModelListTimeoutSec: number;
          maxModelListTimeoutSec: number;
          confirmTargetThreshold: number;
          maxRunTargets: number;
        };
      };
      expect(body.success).toBe(true);
      expect(body.config.interestPatterns).toEqual([]);
      expect(body.config.siteConcurrency).toBe(5);
      expect(body.config.modelConcurrency).toBe(1);
      expect(body.config.modelListTimeoutSec).toBe(10);
      expect(body.config.timeoutMs).toBe(15_000);
      expect(body.config.syncToRouting).toBe(false);
      expect(body.limits.minSiteConcurrency).toBe(configService.MODEL_PROBE_MIN_SITE_CONCURRENCY);
      expect(body.limits.maxSiteConcurrency).toBe(configService.MODEL_PROBE_MAX_SITE_CONCURRENCY);
      expect(body.limits.minModelConcurrency).toBe(configService.MODEL_PROBE_MIN_MODEL_CONCURRENCY);
      expect(body.limits.maxModelConcurrency).toBe(configService.MODEL_PROBE_MAX_MODEL_CONCURRENCY);
      expect(body.limits.minModelListTimeoutSec).toBe(1);
      expect(body.limits.maxModelListTimeoutSec).toBe(60);
      expect(body.limits.maxRunTargets).toBe(runService.MAX_ACTIVE_PROBE_RUN_TARGETS);
      // The confirmation gate is deliberately disabled: the threshold is Infinity,
      // which `JSON.stringify` emits as null. The only surviving pre-run gate is the
      // hard `maxRunTargets` cap above.
      expect(body.limits.confirmTargetThreshold).toBeNull();
    });
  });

  describe('PUT /api/model-probe/config', () => {
    it('merges a partial patch over the stored config instead of resetting omitted fields', async () => {
      const first = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { interestPatterns: ['^gpt-5'], siteConcurrency: 3, modelConcurrency: 2 },
      });
      expect(first.statusCode).toBe(200);

      const second = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { syncToRouting: true },
      });

      expect(second.statusCode).toBe(200);
      const body = second.json() as {
        config: {
          interestPatterns: string[];
          siteConcurrency: number;
          modelConcurrency: number;
          syncToRouting: boolean;
          prompts: string[];
        };
      };
      expect(body.config.interestPatterns).toEqual(['^gpt-5']);
      expect(body.config.siteConcurrency).toBe(3);
      expect(body.config.modelConcurrency).toBe(2);
      expect(body.config.syncToRouting).toBe(true);
      expect(body.config.prompts.length).toBeGreaterThan(0);

      const reread = await app.inject({ method: 'GET', url: '/api/model-probe/config' });
      const rereadConfig = (reread.json() as { config: { siteConcurrency: number; modelConcurrency: number } }).config;
      expect(rereadConfig.siteConcurrency).toBe(3);
      expect(rereadConfig.modelConcurrency).toBe(2);
    });

    it('round-trips modelListTimeoutSec independently of timeoutMs across partial config saves', async () => {
      const setProbeTimeout = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { timeoutMs: 27_000 },
      });
      expect(setProbeTimeout.statusCode).toBe(200);
      expect(setProbeTimeout.json().config).toMatchObject({ modelListTimeoutSec: 10, timeoutMs: 27_000 });

      const setModelListTimeout = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { modelListTimeoutSec: 23 },
      });
      expect(setModelListTimeout.statusCode).toBe(200);
      expect(setModelListTimeout.json().config).toMatchObject({ modelListTimeoutSec: 23, timeoutMs: 27_000 });

      const setOtherField = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { syncToRouting: true },
      });
      expect(setOtherField.statusCode).toBe(200);
      const reread = await app.inject({ method: 'GET', url: '/api/model-probe/config' });
      expect(reread.statusCode).toBe(200);
      expect(reread.json().config).toMatchObject({ modelListTimeoutSec: 23, timeoutMs: 27_000, syncToRouting: true });
    });

    it('maps an uncompilable interest pattern to 400 with the offending entries', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { interestPatterns: ['gpt-(5'] },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json() as {
        success: boolean;
        message: string;
        invalidPatterns: Array<{ source: string; reason: string }>;
      };
      expect(body.success).toBe(false);
      expect(body.invalidPatterns).toHaveLength(1);
      expect(body.invalidPatterns[0]?.source).toBe('gpt-(5');
      expect(body.message).toContain('gpt-(5');
    });

    it('rejects unknown keys and out-of-range numbers', async () => {
      const unknownKey = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { interestPatterns: [], nope: 1 },
      });
      expect(unknownKey.statusCode).toBe(400);
      expect((unknownKey.json() as { message: string }).message).toContain('nope');

      const badConcurrency = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { concurrency: 99 },
      });
      expect(badConcurrency.statusCode).toBe(400);
      expect((badConcurrency.json() as { message: string }).message).toContain('concurrency');

      const badTimeout = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/config',
        payload: { timeoutMs: 10 },
      });
      expect(badTimeout.statusCode).toBe(400);
      expect((badTimeout.json() as { message: string }).message).toContain('timeoutMs');
    });
  });

  describe('site probe profiles', () => {
    it('toggles exact site-model test exclusions from the local catalogue only', async () => {
      const account = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(eq(schema.accounts.siteId, siteId)).get();
      await db.insert(schema.modelAvailability).values({ accountId: account!.id, modelName: 'gpt-local', available: true }).run();
      const listed = await app.inject({ method: 'GET', url: '/api/model-probe/sites' });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().sites[0]).toMatchObject({ probeModels: ['gpt-local'], disabledProbeModels: [] });

      const disabled = await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}/models`,
        payload: { modelName: 'gpt-local', disabled: true } });
      expect(disabled.statusCode).toBe(200);
      expect(disabled.json().disabledProbeModels).toEqual(['gpt-local']);
      expect((await app.inject({ method: 'GET', url: '/api/model-probe/sites' })).json().sites[0].disabledProbeModels)
        .toEqual(['gpt-local']);
      const enabled = await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}/models`,
        payload: { modelName: 'gpt-local', disabled: false } });
      expect(enabled.json().disabledProbeModels).toEqual([]);
      expect((await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}/models`,
        payload: { modelName: 'gpt-local', disabled: 'yes' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'PUT', url: '/api/model-probe/sites/999999/models',
        payload: { modelName: 'gpt-local', disabled: true } })).statusCode).toBe(404);
    });

    it('persists, reloads and clears probe headers without changing production headers or another site', async () => {
      const other = await db.insert(schema.sites).values({
        name: 'other', url: 'https://other.example.com', platform: 'new-api',
      }).returning({ id: schema.sites.id }).get();
      await db.insert(schema.accounts).values({
        siteId: other.id,
        username: 'other-account',
        accessToken: '',
        apiToken: 'other-account-key',
      }).run();
      const saved = await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}`,
        payload: { probeHeaders: { 'X-Probe-Client': 'client-a' } } });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().site.probeHeaders).toEqual({ 'x-probe-client': 'client-a' });
      const listed = (await app.inject({ method: 'GET', url: '/api/model-probe/sites' })).json().sites;
      expect(listed.find((site: { id: number }) => site.id === siteId).probeHeaders).toEqual({ 'x-probe-client': 'client-a' });
      expect(listed.find((site: { id: number }) => site.id === other.id).probeHeaders).toEqual({});
      expect((await db.select().from(schema.sites).all()).every((site) => site.customHeaders === null)).toBe(true);
      const headersService = await import('../../services/modelProbeHeadersService.js');
      expect(await headersService.loadModelProbeHeaders(siteId)).toEqual({ 'x-probe-client': 'client-a' });
      await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}`, payload: { probeUserAgent: 'test-agent' } });
      expect(await headersService.loadModelProbeHeaders(siteId)).toEqual({ 'x-probe-client': 'client-a' });
      const cleared = await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}`, payload: { probeHeaders: {} } });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().site.probeHeaders).toEqual({});
      expect(await headersService.loadModelProbeHeaders(siteId)).toEqual({});
    });

    it.each([
      { 'bad name': 'value' }, { 'X-Test': 'a', 'x-test': 'b' },
      { 'x-test': 'value\r\ninjected: true' }, { 'x-test\n': 'value' }, { '': 'value' },
      { 'x-test': 'value\0' }, { 'x-test': 123 },
    ])('rejects invalid probe headers without persisting them', async (probeHeaders) => {
      const response = await app.inject({ method: 'PUT', url: `/api/model-probe/sites/${siteId}`, payload: { probeHeaders } });
      expect(response.statusCode).toBe(400);
      const service = await import('../../services/modelProbeHeadersService.js');
      expect(await service.loadModelProbeHeaders(siteId)).toEqual({});
    });
    it('lists only sites represented in the Complete Account or Direct Key tabs', async () => {
      const orphan = await db.insert(schema.sites).values({
        name: '未连接旧站点',
        url: 'https://orphan.example.com',
        platform: 'new-api',
        apiKey: 'orphan-site-key',
      }).returning({ id: schema.sites.id }).get();
      const response = await app.inject({ method: 'GET', url: '/api/model-probe/sites' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as { success: boolean; sites: Array<{ id: number; name: string }> };
      expect(body.success).toBe(true);
      expect(body.sites.map((site) => site.id)).toEqual([siteId]);
      expect(body.sites.map((site) => site.name)).not.toContain('未连接旧站点');
      expect(body.sites.map((site) => site.id)).not.toContain(orphan.id);
    });

    it('returns only sites with their probe profile and never leaks the site api key', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/model-probe/sites' });

      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        success: boolean;
        sites: Array<{
        id: number;
        name: string;
        probeEndpointType: string;
        probeUserAgent: string;
        modelProbeEnabled: boolean;
      }>;
      };
      expect(body.success).toBe(true);
      expect(body.sites).toHaveLength(1);
      expect(body.sites[0]).toMatchObject({
        id: siteId,
        name: '主站',
        probeEndpointType: 'auto',
        probeUserAgent: '',
        modelProbeEnabled: true,
      });
      expect(response.payload).not.toContain('site-api-key-should-never-be-served');
      expect(Object.keys(body.sites[0] ?? {})).not.toContain('apiKey');
    });

    it('saves a per-site endpoint and user agent override', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId}`,
        payload: {
          probeEndpointType: 'messages',
          probeUserAgent: '  claude-cli/2.1.63  ',
          modelProbeEnabled: false,
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as { site: { probeEndpointType: string; probeUserAgent: string; modelProbeEnabled: boolean } };
      expect(body.site.probeEndpointType).toBe('messages');
      expect(body.site.probeUserAgent).toBe('claude-cli/2.1.63');
      expect(body.site.modelProbeEnabled).toBe(false);

      const stored = await db.select({
        probeEndpointType: schema.sites.probeEndpointType,
        probeUserAgent: schema.sites.probeUserAgent,
        modelProbeEnabled: schema.sites.modelProbeEnabled,
      }).from(schema.sites).get();
      expect(stored?.probeEndpointType).toBe('messages');
      expect(stored?.probeUserAgent).toBe('claude-cli/2.1.63');
      expect(stored?.modelProbeEnabled).toBe(false);
    });

    it('leaves the sibling field untouched when only one is supplied', async () => {
      await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId}`,
        payload: { probeEndpointType: 'chat', probeUserAgent: 'codex_cli_rs/0.20.0' },
      });

      const response = await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId}`,
        payload: { probeEndpointType: 'responses' },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as { site: { probeEndpointType: string; probeUserAgent: string } };
      expect(body.site.probeEndpointType).toBe('responses');
      expect(body.site.probeUserAgent).toBe('codex_cli_rs/0.20.0');
    });

    it('returns 404 for an unknown site', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId + 9999}`,
        payload: { probeEndpointType: 'chat' },
      });

      expect(response.statusCode).toBe(404);
      expect((response.json() as { success: boolean }).success).toBe(false);
    });

    it('rejects an unusable site id and an out-of-contract profile', async () => {
      const badId = await app.inject({
        method: 'PUT',
        url: '/api/model-probe/sites/abc',
        payload: { probeEndpointType: 'chat' },
      });
      expect(badId.statusCode).toBe(400);

      const badEndpoint = await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId}`,
        payload: { probeEndpointType: 'response' },
      });
      expect(badEndpoint.statusCode).toBe(400);
      expect((badEndpoint.json() as { message: string }).message).toContain('probeEndpointType');

      const longUserAgent = await app.inject({
        method: 'PUT',
        url: `/api/model-probe/sites/${siteId}`,
        payload: { probeUserAgent: 'a'.repeat(513) },
      });
      expect(longUserAgent.statusCode).toBe(400);
    });
  });

  describe('POST /api/model-probe/preview', () => {
    it('returns the preview and never queues a run', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
        sites: [{
          siteId,
          siteName: '主站',
          source: 'live',
          credentialVerified: true,
          targetCount: 0,
          keys: [],
          discoveredCount: 3,
          models: ['gpt-5', 'gpt-5-mini'],
          liveFailure: null,
          notes: [],
        }],
        totalModels: 2,
      }));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/preview',
        payload: { siteIds: [siteId] },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        success: boolean;
        preview: { totalModels: number; sites: Array<{ models: string[]; credentialVerified: boolean }> };
      };
      expect(body.success).toBe(true);
      expect(body.preview.totalModels).toBe(2);
      expect(body.preview.sites[0]?.models).toEqual(['gpt-5', 'gpt-5-mini']);
      expect(body.preview.sites[0]?.credentialVerified).toBe(true);
      expect(previewActiveModelProbeMock).toHaveBeenCalledWith({ siteIds: [siteId] });
      expect(queueActiveModelProbeMock).not.toHaveBeenCalled();
    });

    it('treats an omitted scope as every site', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} });

      expect(response.statusCode).toBe(200);
      expect(previewActiveModelProbeMock).toHaveBeenCalledWith({});
    });

    it('rejects an invalid scope', async () => {
      for (const payload of [{ siteIds: [] }, { siteIds: [0] }, { siteId: 1 }]) {
        const response = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload });
        expect(response.statusCode).toBe(400);
      }
      expect(previewActiveModelProbeMock).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/model-probe/run', () => {
    function queued(taskId: string, reused = false) {
      return { task: { id: taskId, status: 'pending' }, reused };
    }

    it('queues a small sweep and answers 202 with the task id', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 4 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-1'));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { siteIds: [siteId] },
      });

      expect(response.statusCode).toBe(202);
      const body = response.json() as { success: boolean; taskId: string; reused: boolean; targetCount: number };
      expect(body).toMatchObject({ success: true, taskId: 'task-1', reused: false, targetCount: 4 });
      // The gate's own count travels with the scope. Previously it did not, so the
      // runner rediscovered with no memory of what was authorized and the gate
      // bounded nothing that actually executed.
      expect(queueActiveModelProbeMock).toHaveBeenCalledWith({
        siteIds: [siteId],
        authorizedTargetCount: 4,
      });
    });

    /**
     * The gate must hand its count to the runner on EVERY queue path, not only
     * after a dialog. A sweep below the threshold is waved through without
     * confirmation, and that is exactly the case the reported failure scenario
     * exploited: 40 targets at gate time, no dialog, then a recovered site pushing
     * the real sweep to ~250.
     */
    it('authorizes the runner with its own count even when no dialog was needed', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 40 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-unconfirmed'));

      const response = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });

      expect(response.statusCode).toBe(202);
      expect(queueActiveModelProbeMock).toHaveBeenCalledWith({ authorizedTargetCount: 40 });
      const [call] = queueActiveModelProbeMock.mock.calls;
      expect((call?.[0] as { authorizedTargetCount?: number })?.authorizedTargetCount).toBe(40);
    });

    it('authorizes the runner with the confirmed count after a dialog', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 51 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-echoed'));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { confirmedTargetCount: 51 },
      });

      expect(response.statusCode).toBe(202);
      expect(queueActiveModelProbeMock).toHaveBeenCalledWith({ authorizedTargetCount: 51 });
    });

    it('reports a joined run rather than starting a second one', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 1 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-existing', true));

      const response = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ taskId: 'task-existing', reused: true });
    });

    /**
     * The confirmation gate is disabled (threshold = Infinity). A sweep that used
     * to trip the dialog now queues straight through — only the hard 300-target cap
     * can still refuse a run. If the gate is ever re-enabled with a finite
     * threshold, this test flips back to expecting a 409 `confirmation_required`.
     */
    it('queues a large sweep without a confirmation dialog while the gate is disabled', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 51 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-no-gate'));

      const response = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });

      expect(response.statusCode).toBe(202);
      expect(queueActiveModelProbeMock).toHaveBeenCalledWith({ authorizedTargetCount: 51 });
    });

    /**
     * With the gate off, an echoed count is not required and a stale one does not
     * refuse the run: the runner is always authorized with the FRESHLY computed
     * count, not the echoed one, so a drifted echo is simply ignored here.
     */
    it('ignores a mismatched echoed count and authorizes the fresh one while the gate is disabled', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 80 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-fresh-count'));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { confirmedTargetCount: 51 },
      });

      expect(response.statusCode).toBe(202);
      expect(queueActiveModelProbeMock).toHaveBeenCalledWith({ authorizedTargetCount: 80 });
    });

    it('queues once the echoed count matches', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 51 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-confirmed'));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { confirmedTargetCount: 51 },
      });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ taskId: 'task-confirmed', targetCount: 51 });
      expect(queueActiveModelProbeMock).toHaveBeenCalledTimes(1);
    });

    it('does not demand confirmation at or below the threshold', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 50 }));
      queueActiveModelProbeMock.mockReturnValue(queued('task-50'));

      const response = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });

      expect(response.statusCode).toBe(202);
      expect(queueActiveModelProbeMock).toHaveBeenCalledTimes(1);
    });

    it('refuses a target set beyond the hard run cap without queueing', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
        totalModels: runService.MAX_ACTIVE_PROBE_RUN_TARGETS + 1,
        exceedsRunLimit: true,
      }));

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { confirmedTargetCount: runService.MAX_ACTIVE_PROBE_RUN_TARGETS + 1 },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: 'run_limit_exceeded' });
      expect(queueActiveModelProbeMock).not.toHaveBeenCalled();

      // The operator copy comes from the run service, which owns the cap, rather
      // than from a second template here that could describe the same limit
      // differently.
      expect((response.json() as { message: string }).message).toBe(
        runService.buildModelProbeRunLimitMessage(runService.MAX_ACTIVE_PROBE_RUN_TARGETS + 1),
      );
    });

    it('rejects an invalid body before touching the services', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run',
        payload: { siteIds: [siteId], models: ['gpt-5'] },
      });

      expect(response.statusCode).toBe(400);
      expect(previewActiveModelProbeMock).not.toHaveBeenCalled();
      expect(queueActiveModelProbeMock).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/model-probe/run/:taskId/cancel', () => {
    /**
     * The status code carries the meaning here, so each outcome is pinned
     * separately: "stopped it" and "there was nothing left to stop" must not read
     * the same to a caller, or a completed sweep looks cancelled.
     */
    it('accepts a cancellation for a running sweep', async () => {
      requestActiveModelProbeCancellationMock.mockReturnValue('accepted');

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run/task-running/cancel',
      });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ success: true, cancelled: true, taskId: 'task-running' });
      expect(requestActiveModelProbeCancellationMock).toHaveBeenCalledWith('task-running');
    });

    it('answers 404 for a task that is not a known probe sweep', async () => {
      requestActiveModelProbeCancellationMock.mockReturnValue('not_found');

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run/task-unknown/cancel',
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ success: false, code: 'not_found' });
    });

    it('answers 409 for a sweep that already finished', async () => {
      requestActiveModelProbeCancellationMock.mockReturnValue('already_finished');

      const response = await app.inject({
        method: 'POST',
        url: '/api/model-probe/run/task-done/cancel',
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ success: false, code: 'already_finished' });
    });
  });

  describe('DELETE /api/model-probe/results', () => {
    it('deletes EVERY stored result, whatever sites or models they belong to', async () => {
      // Real rows in the temp sqlite — the run-service module is partially mocked
      // here, but `clearModelProbeResults` is deliberately left real via the
      // `...actual` spread, so this exercises the true delete path.
      await db.insert(schema.modelProbeResults).values([
        { siteId, modelName: 'm-a', status: 'supported' },
        { siteId, modelName: 'm-b', status: 'unsupported' },
        { siteId, modelName: 'm-c', status: 'inconclusive' },
      ]).run();
      const before = await db.select().from(schema.modelProbeResults).all();
      expect(before.length).toBe(3);

      const response = await app.inject({ method: 'DELETE', url: '/api/model-probe/results' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ success: true });

      const after = await db.select().from(schema.modelProbeResults).all();
      expect(after).toEqual([]);
    });
  });

  describe('GET /api/model-probe/results', () => {
    it('forwards every normalized filter, sort and paging value', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/model-probe/results?model=%20GPT-5%20&siteId=${siteId}&status=unsupported`
          + '&sortBy=balance&order=asc&limit=20&offset=40&_t=1700000000000',
      });

      expect(response.statusCode).toBe(200);
      expect(listActiveModelProbeResultsMock).toHaveBeenCalledWith({
        model: 'GPT-5',
        siteId,
        status: 'unsupported',
        sortBy: 'balance',
        order: 'asc',
        limit: 20,
        offset: 40,
      });
      const body = response.json() as { success: boolean; items: unknown[]; total: number; query: { sortBy: string } };
      expect(body.success).toBe(true);
      expect(body.total).toBe(0);
      expect(body.query.sortBy).toBe('balance');
    });

    it('forwards nothing when a reset filter form sends blank params', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/model-probe/results?model=&siteId=&status=&sortBy=&order=&limit=&offset=',
      });

      expect(response.statusCode).toBe(200);
      expect(listActiveModelProbeResultsMock).toHaveBeenCalledWith({});
    });

    it('returns the latest recorded balance per site without requiring the browser to run a probe', async () => {
      const olderBalance = {
        siteId, accountId: 90, accountUsername: '备用余额账号', siteRepresentative: true,
        status: 'refreshed', balance: 0, refreshedAt: '2026-12-11T00:00:00Z', reason: null,
      };
      const otherBalance = { ...olderBalance, siteId: siteId + 1, accountId: 91 };
      const newerFailure = {
        ...olderBalance, status: 'failed', balance: null, refreshedAt: null, reason: '余额刷新失败，显示历史金额',
      };
      async function record(type: string, accounts: Array<typeof olderBalance | typeof newerFailure>) {
        const { task } = tasks.startBackgroundTask({ type, title: 'balance fixture', notifyOnSuccess: false, notifyOnFailure: false },
          async () => ({ balanceRefresh: { accounts } }));
        await tasks.waitForBackgroundTaskCompletion(task.id);
      }
      await record(runService.ACTIVE_MODEL_PROBE_TASK_TYPE, [olderBalance, otherBalance]);
      await record(runService.ACTIVE_MODEL_PROBE_TASK_TYPE, [newerFailure]);
      await record('unrelated-task', [{ ...olderBalance, balance: 777 }]);
      listActiveModelProbeResultsMock.mockResolvedValue({ items: [siteId, siteId + 1, siteId + 2].map((id, index) => ({
        id: index + 1, siteId: id, accountId: index + 1, balance: 42, modelName: 'gpt-test', status: 'supported',
      })), total: 3 });

      const response = await app.inject({ method: 'GET', url: '/api/model-probe/results' });
      expect(response.statusCode).toBe(200);
      const items = response.json().items;
      expect(items[0]).toMatchObject({ siteId, balance: 42, balanceRefresh: newerFailure });
      expect(items[1]).toMatchObject({ siteId: siteId + 1, accountId: 2, balanceRefresh: otherBalance });
      expect(items[2]).not.toHaveProperty('balanceRefresh');
    });

    it('rejects an unknown sort field, status and non-numeric id', async () => {
      for (const query of ['sortBy=cost', 'order=ascending', 'status=maybe', 'siteId=abc', 'offset=-1']) {
        const response = await app.inject({ method: 'GET', url: `/api/model-probe/results?${query}` });
        expect(response.statusCode).toBe(400);
      }
      expect(listActiveModelProbeResultsMock).not.toHaveBeenCalled();
    });
  });

  describe('upstream text redaction at the HTTP boundary', () => {
    async function probeTaskWithUpstreamText(): Promise<string> {
      const started = tasks.startBackgroundTask(
        {
          type: runService.ACTIVE_MODEL_PROBE_TASK_TYPE,
          title: '主动模型测活（全部站点）',
          notifyOnSuccess: false,
          notifyOnFailure: false,
        },
        async () => ({
          siteCount: 1,
          probed: 0,
          supported: 0,
          unsupported: 0,
          inconclusive: 0,
          skipped: 0,
          disabled: 0,
          routingSynced: false,
          invalidPatterns: [],
          skippedSites: [{
            siteId,
            siteName: '主站',
            code: 'discovery_failed',
            message: `upstream refused key ${CREDENTIAL}`,
          }],
        }),
      );
      await tasks.waitForBackgroundTaskCompletion(started.task.id);
      tasks.appendBackgroundTaskLog(
        started.task.id,
        `跳过站点 主站（discovery_failed）：upstream refused key ${CREDENTIAL}`,
      );
      return started.task.id;
    }

    /**
     * One assertion per entry in the run service's canonical list of
     * upstream-authored fields, keyed by that exact path string. The final test in
     * this block asserts the keys here equal the exported list, so adding a field
     * there without redacting it fails this suite instead of shipping a leak.
     */
    const coverage: Record<string, () => Promise<void>> = {
      reason: async () => {
        listActiveModelProbeResultsMock.mockResolvedValue({
          items: [{
            id: 1,
            siteId,
            siteName: '主站',
            accountId: 2,
            accountUsername: 'ops',
            balance: 1.5,
            modelName: 'gpt-5',
            status: 'unsupported',
            latencyMs: 120,
            httpStatus: 401,
            failureKind: 'auth',
            reason: `upstream echoed ${CREDENTIAL}`,
            endpointUsed: 'chat',
            promptUsed: 'What is 2+3?',
            userAgentUsed: 'claude-cli/2.1.63',
            checkedAt: '2026-08-21T00:00:00.000Z',
          }],
          total: 1,
        });

        const response = await app.inject({ method: 'GET', url: '/api/model-probe/results' });
        expect(response.statusCode).toBe(200);
        expect(response.payload).not.toContain(CREDENTIAL);
        const body = response.json() as { items: Array<{ reason: string; modelName: string }> };
        expect(body.items[0]?.reason).toContain('[redacted]');
        expect(body.items[0]?.modelName).toBe('gpt-5');
      },
      notes: async () => {
        previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
          sites: [{
            siteId,
            siteName: '主站',
            source: 'cached',
            credentialVerified: false,
            targetCount: 0,
            keys: [],
            discoveredCount: 0,
            models: [],
            liveFailure: { kind: 'empty_unknown', status: null, message: 'no models' },
            notes: [`实时模型发现未返回模型：refused ${CREDENTIAL}`],
          }],
        }));

        const response = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} });
        expect(response.statusCode).toBe(200);
        expect(response.payload).not.toContain(CREDENTIAL);
        const body = response.json() as { preview: { sites: Array<{ notes: string[] }> } };
        expect(body.preview.sites[0]?.notes[0]).toContain('[redacted]');
      },
      'liveFailure.message': async () => {
        previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
          sites: [{
            siteId,
            siteName: '主站',
            source: 'cached',
            credentialVerified: false,
            targetCount: 0,
            keys: [],
            discoveredCount: 1,
            models: ['gpt-5'],
            liveFailure: { kind: 'transport', status: 500, message: `boom for ${CREDENTIAL}` },
            notes: [],
          }],
          totalModels: 1,
        }));

        const response = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} });
        expect(response.statusCode).toBe(200);
        expect(response.payload).not.toContain(CREDENTIAL);
        const body = response.json() as {
          preview: { sites: Array<{ liveFailure: { kind: string; status: number; message: string } }> };
        };
        expect(body.preview.sites[0]?.liveFailure.message).toContain('[redacted]');
        expect(body.preview.sites[0]?.liveFailure.kind).toBe('transport');
        expect(body.preview.sites[0]?.liveFailure.status).toBe(500);
      },
      'skipped.message': async () => {
        previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
          skipped: [{
            siteId,
            siteName: '主站',
            code: 'discovery_failed',
            message: `discovery failed for ${CREDENTIAL}`,
          }],
        }));

        const response = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} });
        expect(response.statusCode).toBe(200);
        expect(response.payload).not.toContain(CREDENTIAL);
        const body = response.json() as {
          preview: { skipped: Array<{ code: string; message: string }> };
        };
        expect(body.preview.skipped[0]?.message).toContain('[redacted]');
        expect(body.preview.skipped[0]?.code).toBe('discovery_failed');
      },
      'skippedSites.message': async () => {
        const taskId = await probeTaskWithUpstreamText();

        const response = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
        expect(response.statusCode).toBe(200);
        expect(response.payload).not.toContain(CREDENTIAL);
        const body = response.json() as {
          task: {
            logs: Array<{ message: string }>;
            result: { skippedSites: Array<{ message: string; code: string }>; siteCount: number };
          };
        };
        expect(body.task.result.skippedSites[0]?.message).toContain('[redacted]');
        expect(body.task.result.skippedSites[0]?.code).toBe('discovery_failed');
        expect(body.task.result.siteCount).toBe(1);
      },
    };

    for (const [field, assertion] of Object.entries(coverage)) {
      it(`redacts ${field}`, assertion);
    }

    it('covers exactly the fields the run service marks as upstream-authored', () => {
      expect(Object.keys(coverage).sort()).toEqual([...runService.MODEL_PROBE_UPSTREAM_TEXT_FIELDS].sort());
    });

    it('redacts a background task log line that quotes an upstream discovery error', async () => {
      const taskId = await probeTaskWithUpstreamText();

      const detail = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
      expect(detail.payload).not.toContain(CREDENTIAL);
      const detailBody = detail.json() as { task: { logs: Array<{ message: string; seq: number }> } };
      const skipLog = detailBody.task.logs.find((entry) => entry.message.includes('跳过站点'));
      expect(skipLog?.message).toContain('[redacted]');
      expect(skipLog?.message).toContain('主站');

      const list = await app.inject({ method: 'GET', url: '/api/tasks' });
      expect(list.payload).not.toContain(CREDENTIAL);
      const listBody = list.json() as { tasks: Array<{ id: string; logs: Array<{ message: string }> }> };
      const listed = listBody.tasks.find((entry) => entry.id === taskId);
      expect(listed?.logs.some((entry) => entry.message.includes('[redacted]'))).toBe(true);
    });

    it('masks secret shapes the probe never held while keeping the diagnosis readable', () => {
      const cases: Array<[string, string[]]> = [
        ['rejected key sk-proj-AbCdEf123456789 upstream', ['sk-proj-AbCdEf123456789']],
        ['Authorization: Bearer abc123def456ghi789', ['abc123def456ghi789']],
        ['token=ghp_ABCDEFGH123456789 expired', ['ghp_ABCDEFGH123456789']],
        ['{"api_key":"someLongSecretValue"}', ['someLongSecretValue']],
        ['bad jwt eyJhbGciOi.eyJzdWIi.SflKxwRJ', ['eyJhbGciOi.eyJzdWIi.SflKxwRJ']],
        ['"password": "hunter2hunter2"', ['hunter2hunter2']],
      ];

      for (const [input, secrets] of cases) {
        const redacted = apiService.redactUpstreamProbeText(input);
        for (const secret of secrets) {
          expect(redacted).not.toContain(secret);
        }
        expect(redacted).toContain('[redacted]');
      }

      // Idempotent, and no double mask for a scheme-prefixed header.
      const once = apiService.redactUpstreamProbeText('Authorization: Bearer abc123def456ghi789');
      expect(once).toBe('Authorization: Bearer [redacted]');
      expect(apiService.redactUpstreamProbeText(once)).toBe(once);
    });

    it('leaves ordinary upstream diagnosis text untouched', () => {
      for (const text of [
        '模型不存在：gpt-5-turbo',
        '{"error":{"message":"model not found","code":"model_not_found","type":"invalid_request_error"}}',
        'HTTP 429 上游负载已饱和，请稍后重试',
        '站点已停用，批量探测不会对其消耗配额',
      ]) {
        expect(apiService.redactUpstreamProbeText(text)).toBe(text);
      }
    });

    it('redacts the backfilled logs of a finished probe sweep on the generic stream', async () => {
      // `/api/update-center/tasks/:id/stream` resolves ANY task id, so it is a
      // second exit for the same log lines. This covers the backfill branch only —
      // the task is already finished, so the route returns before subscribing. The
      // live-tail branch has its own test below.
      const taskId = await probeTaskWithUpstreamText();

      const response = await app.inject({
        method: 'GET',
        url: `/api/update-center/tasks/${taskId}/stream`,
      });

      expect(response.payload).not.toContain(CREDENTIAL);
      expect(response.payload).toContain('[redacted]');
    });

    /**
     * The branch an operator actually watches: logs pushed while the sweep is still
     * running, through `subscribeToBackgroundTaskLogs`. `app.inject` cannot reach it
     * (it buffers until the response ends, and the route only subscribes for a task
     * that is still pending/running), so this drives a real listening server and
     * reads the stream incrementally.
     */
    it('redacts a probe log pushed live while the sweep is still running', async () => {
      let releaseTask: () => void = () => {};
      const taskGate = new Promise<void>((resolve) => { releaseTask = resolve; });

      const started = tasks.startBackgroundTask(
        {
          type: runService.ACTIVE_MODEL_PROBE_TASK_TYPE,
          title: '主动模型测活（全部站点）',
          notifyOnSuccess: false,
          notifyOnFailure: false,
        },
        async () => {
          await taskGate;
          return { probed: 0 };
        },
      );
      const taskId = started.task.id;

      // A line that exists before the request, so its arrival marks the point where
      // the route has drained the backfill and subscribed. Anything appended after
      // it can only reach the client through the live subscriber.
      tasks.appendBackgroundTaskLog(taskId, 'BACKFILL_SENTINEL');

      // A dedicated listening instance: the shared `app` is inject-only.
      const streamApp = Fastify();
      await streamApp.register(updateCenterRoutes);
      const address = await streamApp.listen({ port: 0, host: '127.0.0.1' });
      let received = '';
      try {
        const response = await fetch(`${address}/api/update-center/tasks/${taskId}/stream`, {
          headers: { Accept: 'text/event-stream' },
        });
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();

        const readUntil = async (marker: string) => {
          const deadline = Date.now() + 10_000;
          while (!received.includes(marker)) {
            if (Date.now() > deadline) throw new Error(`stream never delivered ${marker}: ${received}`);
            const { done, value } = await reader.read();
            if (done) throw new Error(`stream closed before ${marker}: ${received}`);
            received += decoder.decode(value, { stream: true });
          }
        };

        await readUntil('BACKFILL_SENTINEL');
        tasks.appendBackgroundTaskLog(
          taskId,
          `跳过站点 主站（discovery_failed）：upstream refused key ${CREDENTIAL}`,
        );
        await readUntil('discovery_failed');
        await reader.cancel();
      } finally {
        releaseTask();
        await tasks.waitForBackgroundTaskCompletion(taskId);
        await streamApp.close();
      }

      expect(received).toContain('discovery_failed');
      expect(received).not.toContain(CREDENTIAL);
      expect(received).toContain('[redacted]');
    }, 30_000);

    it('keeps serving the logs of tasks that are not probe sweeps', async () => {
      const started = tasks.startBackgroundTask(
        { type: 'site-announcements-sync', title: '同步站点公告', notifyOnSuccess: false, notifyOnFailure: false },
        async () => ({ ok: true }),
      );
      await tasks.waitForBackgroundTaskCompletion(started.task.id);
      tasks.appendBackgroundTaskLog(started.task.id, '同步了 3 条公告');

      const response = await app.inject({ method: 'GET', url: `/api/tasks/${started.task.id}` });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { task: { logs: Array<{ message: string }> } };
      expect(body.task.logs.some((entry) => entry.message === '同步了 3 条公告')).toBe(true);
    });

    it('never serializes a credential even if a future run structure carries one', async () => {
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
        sites: [{
          siteId,
          siteName: '主站',
          source: 'live',
          credentialVerified: true,
          targetCount: 0,
          keys: [],
          discoveredCount: 1,
          models: ['gpt-5'],
          liveFailure: null,
          notes: [],
          credential: CREDENTIAL,
          account: { id: 2, apiToken: CREDENTIAL },
        }],
        totalModels: 1,
        credential: CREDENTIAL,
      }));

      const preview = await app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} });
      expect(preview.statusCode).toBe(200);
      expect(preview.payload).not.toContain(CREDENTIAL);
      // The JSON key, not the word: `credentialVerified` is a legitimate field.
      expect(preview.payload).not.toContain('"credential"');
      expect(preview.payload).not.toContain('"apiToken"');
      expect(preview.payload).not.toContain('"account"');

      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({
        totalModels: 90,
        sites: [{
          siteId,
          siteName: '主站',
          source: 'live',
          credentialVerified: true,
          targetCount: 0,
          keys: [],
          discoveredCount: 90,
          models: ['gpt-5'],
          liveFailure: null,
          notes: [],
          credential: CREDENTIAL,
        }],
      }));
      // The gate is disabled, so a 90-target run queues rather than returning a 409
      // dialog. The 202 body still echoes the preview, so the same redaction
      // guarantee has to hold on this path too.
      queueActiveModelProbeMock.mockReturnValue({ task: { id: 'task-redaction', status: 'pending' }, reused: false });
      const queuedRun = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });
      expect(queuedRun.statusCode).toBe(202);
      expect(queuedRun.payload).not.toContain(CREDENTIAL);
      expect(queuedRun.payload).not.toContain('"credential"');
    });

    /**
     * The truncate-vs-redact ordering, pinned at the case the old code got wrong.
     *
     * `redactUpstreamProbeText` used to truncate first and match afterwards. The
     * rationale was that a bisected secret is harmless because the surviving
     * prefix still matches — true for the `sk-` and `bearer` rules, and false for
     * the JWT rule, which requires all three dot-separated segments and so does
     * not match a prefix at all. A JWT straddling the cut was therefore served
     * with header and payload intact: base64url JSON, i.e. readable claims.
     *
     * These tests construct exactly that straddle, so a revert to either pure
     * ordering is caught: truncate-then-redact fails the leak assertions, and
     * redact-then-truncate fails the bounded-window assertion below.
     */
    describe('overlap-window redaction', () => {
      /** Read per test: `apiService` is only bound in `beforeAll`. */
      const bounds = () => ({
        MAX: apiService.MAX_UPSTREAM_TEXT_LENGTH,
        OVERLAP: apiService.UPSTREAM_REDACTION_OVERLAP,
      });

      /** A syntactically real JWT whose segments are decodable base64url JSON. */
      function buildJwt(payload: Record<string, unknown>, signatureLength: number) {
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const header = encode({ alg: 'HS256', typ: 'JWT' });
        return {
          header,
          payload: encode(payload),
          token: `${header}.${encode(payload)}.${'S'.repeat(signatureLength)}`,
        };
      }

      /**
       * Builds text in which `secret` begins at ABSOLUTE index `MAX - surviving`,
       * so exactly `surviving` of its characters fall before the served cut and
       * the rest fall after it.
       *
       * Absolute, because positioning relative to the filler silently drifts by
       * the length of the leading `HTTP NNN: ` — which is enough to push the whole
       * secret past the cut, where it is masked and then dropped. That version of
       * the test passes under both orderings and pins nothing. The returned
       * `assertStraddles` makes the layout an assertion rather than a comment.
       */
      function straddlingText(input: { lead: string; secret: string; surviving: number; trail: string }) {
        const { MAX } = bounds();
        const fillerLength = MAX - input.surviving - input.lead.length - 1;
        // Space before the secret: every SECRET_PATTERN anchors on `\b`, so filler
        // running straight into the secret matches nothing under any ordering.
        const text = `${input.lead}${'y'.repeat(fillerLength)} ${input.secret}${input.trail}`;
        const secretStart = text.indexOf(input.secret);

        return {
          text,
          assertStraddles() {
            expect(fillerLength).toBeGreaterThan(0);
            expect(secretStart).toBe(MAX - input.surviving);
            expect(secretStart).toBeLessThan(MAX);
            expect(secretStart + input.secret.length).toBeGreaterThan(MAX);
          },
        };
      }

      it('masks a JWT that straddles the served boundary instead of serving its claims', () => {
        const { MAX } = bounds();
        const jwt = buildJwt(
          { sub: 'ops@example.com', tenant: 'acme-prod', scope: 'admin:all', iat: 1700000000 },
          64,
        );
        // Position the token so header and payload land before the cut and only
        // the tail of the signature lands after it. That is the shape where the
        // JWT pattern stops matching once the text is truncated first.
        // Header, payload and two signature characters land before the cut; the
        // rest of the signature lands after it. That is the shape where the JWT
        // rule stops matching once the text is truncated first, because it needs
        // all three dot-separated segments.
        const headOnly = `${jwt.header}.${jwt.payload}.SS`;
        const { text, assertStraddles } = straddlingText({
          lead: 'HTTP 401: ',
          secret: jwt.token,
          surviving: headOnly.length,
          trail: ' rejected',
        });
        assertStraddles();
        expect(text.slice(0, MAX)).toContain(headOnly);

        const redacted = apiService.redactUpstreamProbeText(text);

        expect(redacted).not.toContain(jwt.header);
        expect(redacted).not.toContain(jwt.payload);
        expect(redacted).not.toContain(jwt.token);
        expect(redacted).toContain('[redacted]');
        // Decoding what is served must not yield the claims.
        expect(Buffer.from(redacted, 'base64url').toString()).not.toContain('acme-prod');
      });

      it('masks an sk- key and a bearer token that straddle the boundary', () => {
        const secrets = ['sk-proj-STRADDLINGKEY0123456789abcdef', 'Bearer STRADDLINGBEARER0123456789'];

        for (const secret of secrets) {
          // Leave exactly 8 characters of the secret before the cut. Both rules
          // need 8+ characters after their prefix (`sk-`, `Bearer `), so an
          // 8-character survivor is too short to match on its own: truncating
          // first served `sk-proj-` / `Bearer S` with no mask at all.
          const surviving = 8;
          const fragment = secret.slice(0, surviving);
          const { text, assertStraddles } = straddlingText({
            lead: 'HTTP 500: ',
            secret,
            surviving,
            trail: ' denied',
          });
          assertStraddles();

          // Proves the fragment really is unmatchable alone, so the assertions
          // below are about the window and not about a lucky prefix match.
          expect(apiService.redactUpstreamProbeText(fragment)).toBe(fragment);

          const redacted = apiService.redactUpstreamProbeText(text);

          // The secret is gone — that is the property. What straddles the cut now
          // is the MASK, so only its first `surviving` characters are served
          // (`[redacte` for the sk- rule; `Bearer [` for the bearer rule, which
          // keeps its label). Derive that rather than hardcoding either shape.
          const maskedWhole = apiService.redactUpstreamProbeText(secret);
          expect(maskedWhole).not.toBe(secret);

          expect(redacted).not.toContain(secret);
          expect(redacted).not.toContain(fragment);
          expect(redacted).toContain(maskedWhole.slice(0, surviving));
        }
      });

      it('keeps the window wide enough for a JWT with fat claims', () => {
        const { OVERLAP } = bounds();
        // ~2 KB of claims: the realistic upper end for a token carrying scopes or
        // an embedded identity document. The overlap must cover it whole, or the
        // token is bisected at the WINDOW edge and the leak returns one layer out.
        const jwt = buildJwt({ sub: 'ops@example.com', roles: 'r'.repeat(1_400), tenant: 'acme-prod' }, 86);
        expect(jwt.token.length).toBeGreaterThan(1_800);
        expect(jwt.token.length).toBeLessThan(OVERLAP);

        const { text, assertStraddles } = straddlingText({
          lead: 'HTTP 403: ',
          secret: jwt.token,
          surviving: 40,
          trail: ' expired',
        });
        assertStraddles();

        const redacted = apiService.redactUpstreamProbeText(text);

        expect(redacted).not.toContain(jwt.header);
        expect(redacted).not.toContain(jwt.payload);
        expect(redacted).toContain('[redacted]');
      });

      /**
       * Bounded output, whatever the input size. This does NOT discriminate the
       * two orderings — redact-then-truncate would emit the same bytes here,
       * because a masked far secret is cut away too. It pins the other half of
       * the contract: the window must stay a window, so a change that dropped
       * the final truncation (or widened it to the whole body) fails here.
       */
      it('serves a bounded slice of a multi-megabyte body', () => {
        const { MAX } = bounds();
        const farSecret = 'sk-proj-FARAWAYKEY0123456789abcdef';
        const text = `HTTP 502: ${'q'.repeat(4_000_000)} ${farSecret}`;

        const redacted = apiService.redactUpstreamProbeText(text);

        expect(redacted).not.toContain(farSecret);
        expect(redacted.length).toBeLessThanOrEqual(MAX + 16);
      });

      it('marks a body as truncated even when masking shrinks it under the cap', () => {
        const jwt = buildJwt({ sub: 'ops', roles: 'r'.repeat(1_200) }, 64);
        const redacted = apiService.redactUpstreamProbeText(`HTTP 401: ${jwt.token}`);

        expect(redacted).toContain('[redacted]');
        // Shorter than MAX after masking, but the source was longer than what is
        // served, so saying "truncated" stays honest.
        expect(redacted).toContain('（已截断）');
      });

      it('leaves text at or under the cap completely alone', () => {
        const { MAX } = bounds();
        const exact = 'a'.repeat(MAX);
        expect(apiService.redactUpstreamProbeText(exact)).toBe(exact);
        expect(apiService.redactUpstreamProbeText(exact)).not.toContain('（已截断）');
      });
    });

    /**
     * `redactUnknownDeep` fails CLOSED past its node budget: text it will not
     * visit is replaced by the mask rather than passed through. Without this,
     * "pad the summary with 5000 nodes, then put the secret after them" would be
     * a way to skip redaction entirely — the exact opposite of what a cost limit
     * should do.
     */
    it('masks task result text it runs out of budget to visit', async () => {
      const budget = apiService.MAX_TASK_REDACTION_NODES;
      const started = tasks.startBackgroundTask(
        {
          type: runService.ACTIVE_MODEL_PROBE_TASK_TYPE,
          title: '主动模型测活（全部站点）',
          notifyOnSuccess: false,
          notifyOnFailure: false,
        },
        async () => ({
          // Burns the budget, then a plain string and a nested object well past it.
          padding: Array.from({ length: budget + 200 }, (_unused, index) => `pad-${index}`),
          tail: `upstream refused key ${CREDENTIAL}`,
          nested: { message: `also refused ${CREDENTIAL}` },
          probed: 7,
        }),
      );
      await tasks.waitForBackgroundTaskCompletion(started.task.id);

      const response = await app.inject({ method: 'GET', url: `/api/tasks/${started.task.id}` });

      expect(response.statusCode).toBe(200);
      expect(response.payload).not.toContain(CREDENTIAL);
      const body = response.json() as {
        task: { result: { tail: unknown; nested: unknown; probed: unknown } };
      };
      // Whole-value masks, not per-pattern redaction: these were never visited.
      expect(body.task.result.tail).toBe('[redacted]');
      expect(body.task.result.nested).toBe('[redacted]');
      // Counters carry no text, so a truncated summary stays readable.
      expect(body.task.result.probed).toBe(7);
    });

    it('truncates an enormous upstream body instead of relaying it whole', async () => {
      listActiveModelProbeResultsMock.mockResolvedValue({
        items: [{
          id: 1,
          siteId,
          siteName: '主站',
          accountId: null,
          accountUsername: null,
          balance: null,
          modelName: 'gpt-5',
          status: 'inconclusive',
          latencyMs: null,
          httpStatus: 502,
          failureKind: 'network',
          reason: 'x'.repeat(5_000),
          endpointUsed: null,
          promptUsed: null,
          userAgentUsed: null,
          checkedAt: null,
        }],
        total: 1,
      });

      const response = await app.inject({ method: 'GET', url: '/api/model-probe/results' });
      const body = response.json() as { items: Array<{ reason: string }> };
      expect(body.items[0]?.reason.length).toBeLessThan(2_000);
    });
  });

  describe('routing independence', () => {
    it('serves every endpoint with PROXY_ROUTING_ENABLED=false', async () => {
      config.proxyRoutingEnabled = false;
      previewActiveModelProbeMock.mockResolvedValue(emptyPreview({ totalModels: 2 }));
      queueActiveModelProbeMock.mockReturnValue({ task: { id: 'task-no-routing' }, reused: false });

      const responses = await Promise.all([
        app.inject({ method: 'GET', url: '/api/model-probe/config' }),
        app.inject({ method: 'PUT', url: '/api/model-probe/config', payload: { concurrency: 2 } }),
        app.inject({ method: 'GET', url: '/api/model-probe/sites' }),
        app.inject({
          method: 'PUT',
          url: `/api/model-probe/sites/${siteId}`,
          payload: { probeEndpointType: 'chat' },
        }),
        app.inject({ method: 'POST', url: '/api/model-probe/preview', payload: {} }),
        app.inject({ method: 'GET', url: '/api/model-probe/results' }),
      ]);
      for (const response of responses) {
        expect(response.statusCode).toBe(200);
      }

      const run = await app.inject({ method: 'POST', url: '/api/model-probe/run', payload: {} });
      expect(run.statusCode).toBe(202);
      expect(run.json()).toMatchObject({ taskId: 'task-no-routing' });
    });

    /**
     * Per-file, by design. The test above is the one that establishes something
     * about behaviour (every endpoint answers 200 with routing disabled); this one
     * only says the route file and the presenter do not name routing modules
     * themselves.
     *
     * It is not evidence about the transitive closure, which does reach routing via
     * runtimeModelProbe -> oauth/service -> modelService -> tokenRouter.
     */
    it('names no routing module in the route or presenter import lists', () => {
      const here = fileURLToPath(new URL('.', import.meta.url));
      const sources = [
        readFileSync(join(here, 'modelProbe.ts'), 'utf8'),
        readFileSync(join(here, '../../services/modelProbeApiService.ts'), 'utf8'),
      ];
      const forbidden = [
        'tokenRouter',
        'routeRefreshWorkflow',
        'routeDecision',
        'routeCooldownService',
        'modelService',
      ];

      for (const source of sources) {
        const staticImports = source.match(/^\s*import\s[^;]+;/gm) ?? [];
        for (const statement of staticImports) {
          for (const name of forbidden) {
            expect(statement).not.toContain(name);
          }
        }
      }
    });
  });
});

