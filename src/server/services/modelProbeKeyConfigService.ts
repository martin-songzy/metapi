import { sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import { modelProbeKeyConfigSchema, type ModelProbeKeyConfig } from '../contracts/modelProbePayloads.js';
import { normalizeModelProbeEndpointType } from '../../shared/modelProbeEndpointTypes.js';
import { exportSiteModelProbeHeaders } from './modelProbeHeadersService.js';
import { listModelProbeStreamingSiteIds } from './modelProbeSiteStreamService.js';

export type { ModelProbeKeyConfig };
export type ModelProbeKeySetting = ModelProbeKeyConfig & { siteId: number; accountId: number; tokenId: number };
const PREFIX = 'model_probe_key_v1:';
const settingKey = (siteId: number, accountId: number, tokenId: number) => `${PREFIX}${accountId}:${tokenId}:${siteId}`;
const prefixCondition = (prefix: string) => sql`substr(${schema.settings.key}, 1, ${prefix.length}) = ${prefix}`;

export function isModelProbeKeyConfigSettingKey(key: string) {
  return key.startsWith(PREFIX);
}

export async function saveModelProbeKeyConfig(row: ModelProbeKeySetting, tx: typeof db = db) {
  const { siteId, accountId, tokenId, ...value } = row;
  await upsertSetting(settingKey(siteId, accountId, tokenId), value, tx);
}

export async function deleteModelProbeKeyConfigs(tx: typeof db, accountId?: number, tokenId?: number) {
  const prefix = accountId === undefined ? PREFIX
    : tokenId === undefined ? `${PREFIX}${accountId}:` : `${PREFIX}${accountId}:${tokenId}:`;
  await tx.delete(schema.settings).where(prefixCondition(prefix)).run();
}

export async function exportModelProbeKeyConfigs(siteIds: number[]): Promise<ModelProbeKeySetting[]> {
  const allowed = new Set(siteIds);
  const rows = await db.select().from(schema.settings).where(prefixCondition(PREFIX)).all();
  const result: ModelProbeKeySetting[] = [];
  for (const row of rows) {
    const [accountId, tokenId, siteId] = row.key.slice(PREFIX.length).split(':').map(Number);
    if (!allowed.has(siteId) || row.key !== settingKey(siteId, accountId, tokenId)) continue;
    try {
      const parsed = modelProbeKeyConfigSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) result.push({ siteId, accountId, tokenId, ...parsed.data });
    } catch { /* Ignore malformed optional settings. */ }
  }
  return result;
}

type SiteDefaults = Pick<typeof schema.sites.$inferSelect, 'id' | 'probeEndpointType' | 'probeUserAgent' | 'modelProbeEnabled'>;

/** One read per settings family for a whole sweep, including old site-only backups. */
export async function loadModelProbeKeyConfigs(sites: SiteDefaults[]) {
  const ids = sites.map((site) => site.id);
  const [rows, headerRows, streams] = await Promise.all([
    exportModelProbeKeyConfigs(ids), exportSiteModelProbeHeaders(ids), listModelProbeStreamingSiteIds(),
  ]);
  const headers = new Map(headerRows.map((row) => [row.siteId, row.headers]));
  const overrides = new Map<string, ModelProbeKeyConfig>();
  const enabledSites = new Set<number>();
  for (const { siteId, accountId, tokenId, ...config } of rows) {
    overrides.set(`${siteId}:${accountId}:${tokenId}`, config);
    if (config.modelProbeEnabled) enabledSites.add(siteId);
  }
  return {
    enabledSites,
    get(site: SiteDefaults, accountId?: number, tokenId?: number): ModelProbeKeyConfig {
      return overrides.get(`${site.id}:${accountId}:${tokenId}`) ?? {
        modelProbeEnabled: site.modelProbeEnabled !== false,
        probeEndpointType: normalizeModelProbeEndpointType(site.probeEndpointType),
        probeStream: streams.has(site.id),
        probeUserAgent: site.probeUserAgent ?? '',
        probeClientSimulation: 'none',
        probeHeaders: headers.get(site.id) ?? {},
      };
    },
  };
}

export type ModelProbeKeyConfigs = Awaited<ReturnType<typeof loadModelProbeKeyConfigs>>;
