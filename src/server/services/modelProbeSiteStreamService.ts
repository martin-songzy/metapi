import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';

const SETTING_PREFIX = 'model_probe_stream_v1:';

const settingKey = (siteId: number) => `${SETTING_PREFIX}${siteId}`;
const prefixCondition = () => sql`substr(${schema.settings.key}, 1, ${SETTING_PREFIX.length}) = ${SETTING_PREFIX}`;

export function isModelProbeStreamSettingKey(key: string): boolean {
  return key.startsWith(SETTING_PREFIX);
}

export async function listModelProbeStreamingSiteIds(): Promise<Set<number>> {
  const rows = await db.select().from(schema.settings).where(prefixCondition()).all();
  const ids = new Set<number>();
  for (const { key, value } of rows) {
    const siteId = Number(key.slice(SETTING_PREFIX.length));
    if (value === 'true' && Number.isSafeInteger(siteId) && siteId > 0 && key === settingKey(siteId)) {
      ids.add(siteId);
    }
  }
  return ids;
}

export async function loadModelProbeSiteStream(siteId: number, txDb: typeof db = db): Promise<boolean> {
  const row = await txDb.select().from(schema.settings).where(eq(schema.settings.key, settingKey(siteId))).get();
  return row?.value === 'true';
}

export async function deleteModelProbeSiteStream(siteId: number | undefined, txDb: typeof db = db): Promise<void> {
  await txDb.delete(schema.settings).where(siteId === undefined
    ? prefixCondition()
    : eq(schema.settings.key, settingKey(siteId))).run();
}

export async function saveModelProbeSiteStream(siteId: number, stream: boolean, txDb: typeof db = db): Promise<void> {
  if (stream) await upsertSetting(settingKey(siteId), true, txDb);
  else await deleteModelProbeSiteStream(siteId, txDb);
}
