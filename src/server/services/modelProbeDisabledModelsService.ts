import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';

import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';

const PREFIX = 'model_probe_disabled_model_v1:';
const settingKey = (siteId: number, modelName: string) => `${PREFIX}${siteId}:${createHash('sha256').update(modelName).digest('hex')}`;
const prefixCondition = (prefix: string) => sql`substr(${schema.settings.key}, 1, ${prefix.length}) = ${prefix}`;

export type DisabledProbeModel = { siteId: number; modelName: string };

export async function listDisabledProbeModels(siteIds: number[]): Promise<Map<number, Set<string>>> {
  const result = new Map<number, Set<string>>();
  if (siteIds.length === 0) return result;
  const allowed = new Set(siteIds);
  const rows = await db.select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings).where(prefixCondition(PREFIX)).all();
  for (const row of rows) {
    const split = row.key.indexOf(':', PREFIX.length);
    const siteId = Number(row.key.slice(PREFIX.length, split));
    if (!allowed.has(siteId) || split < 0) continue;
    try {
      const modelName = JSON.parse(row.value);
      if (typeof modelName !== 'string' || !modelName || row.value !== JSON.stringify(modelName)
        || row.key !== settingKey(siteId, modelName)) continue;
      const names = result.get(siteId) ?? new Set<string>();
      names.add(modelName);
      result.set(siteId, names);
    } catch {
      // Ignore malformed settings created outside the API.
    }
  }
  return result;
}

export async function saveDisabledProbeModel(siteId: number, modelName: string, disabled: boolean, tx: typeof db = db): Promise<void> {
  const key = settingKey(siteId, modelName);
  if (disabled) {
    await upsertSetting(key, modelName, tx);
    return;
  }
  await tx.delete(schema.settings).where(eq(schema.settings.key, key)).run();
}

export async function exportDisabledProbeModels(siteIds: number[]): Promise<DisabledProbeModel[]> {
  const map = await listDisabledProbeModels(siteIds);
  return [...map].flatMap(([siteId, models]) => [...models].map((modelName) => ({ siteId, modelName })));
}

export async function replaceDisabledProbeModels(siteId: number, models: string[], tx: typeof db = db): Promise<void> {
  await tx.delete(schema.settings).where(prefixCondition(`${PREFIX}${siteId}:`)).run();
  for (const modelName of new Set(models)) {
    await upsertSetting(settingKey(siteId, modelName), modelName, tx);
  }
}

export async function deleteDisabledProbeModels(siteIds: number[], tx: typeof db = db): Promise<void> {
  for (const siteId of siteIds) {
    await tx.delete(schema.settings).where(prefixCondition(`${PREFIX}${siteId}:`)).run();
  }
}

export function isDisabledProbeModelSettingKey(key: string): boolean {
  return key.startsWith(PREFIX);
}
