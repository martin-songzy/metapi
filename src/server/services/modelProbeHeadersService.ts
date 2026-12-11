import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import { readSiteCustomHeaders, type SiteCustomHeadersRecord } from './siteCustomHeaders.js';

const MODEL_PROBE_HEADERS_SETTING_PREFIX = 'model_probe_headers_v1:';

export type SiteModelProbeHeaders = {
  siteId: number;
  headers: SiteCustomHeadersRecord;
};

// Separate from sites.customHeaders: these headers must only reach model probes.
function settingKey(siteId: number): string {
  return `${MODEL_PROBE_HEADERS_SETTING_PREFIX}${siteId}`;
}

export function isModelProbeHeadersSettingKey(key: string): boolean {
  return key.startsWith(MODEL_PROBE_HEADERS_SETTING_PREFIX);
}

function allModelProbeHeadersCondition() {
  // LIKE would treat the underscores in the prefix as wildcards.
  return sql`substr(${schema.settings.key}, 1, ${MODEL_PROBE_HEADERS_SETTING_PREFIX.length}) = ${MODEL_PROBE_HEADERS_SETTING_PREFIX}`;
}

export async function exportSiteModelProbeHeaders(siteIds: number[]): Promise<SiteModelProbeHeaders[]> {
  const allowedSiteIds = new Set(siteIds);
  const rows = await db.select().from(schema.settings)
    .where(allModelProbeHeadersCondition()).all();
  const result: SiteModelProbeHeaders[] = [];
  for (const row of rows) {
    const siteId = Number(row.key.slice(MODEL_PROBE_HEADERS_SETTING_PREFIX.length));
    if (!allowedSiteIds.has(siteId) || row.key !== settingKey(siteId)) continue;
    const headers = readSiteCustomHeaders(row.value);
    if (headers) result.push({ siteId, headers });
  }
  return result.sort((left, right) => left.siteId - right.siteId);
}

export async function deleteModelProbeHeaders(siteId: number | undefined, txDb: typeof db = db): Promise<void> {
  await txDb.delete(schema.settings).where(siteId === undefined
    ? allModelProbeHeadersCondition()
    : eq(schema.settings.key, settingKey(siteId))).run();
}

export async function loadModelProbeHeaders(siteId: number, txDb: typeof db = db): Promise<SiteCustomHeadersRecord> {
  const row = await txDb.select().from(schema.settings)
    .where(eq(schema.settings.key, settingKey(siteId))).get();
  return readSiteCustomHeaders(row?.value) ?? {};
}

export async function saveModelProbeHeaders(
  siteId: number,
  headers: SiteCustomHeadersRecord,
  txDb: typeof db = db,
): Promise<void> {
  if (Object.keys(headers).length === 0) {
    await deleteModelProbeHeaders(siteId, txDb);
    return;
  }
  await upsertSetting(settingKey(siteId), headers, txDb);
}
