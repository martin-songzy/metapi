import { listBackgroundTasks } from './backgroundTaskService.js';
import {
  ACTIVE_MODEL_PROBE_TASK_TYPE,
  type ModelProbeBalanceRefresh,
  type ModelProbeRunSummary,
} from './modelProbeRunService.js';

export type ModelProbeBalanceSnapshot = ModelProbeBalanceRefresh['accounts'][number];

export function createModelProbeBalanceLookup(refresh?: ModelProbeBalanceRefresh) {
  const byAccount = new Map<number, ModelProbeBalanceSnapshot>();
  const bySite = new Map<number, ModelProbeBalanceSnapshot>();
  for (const entry of refresh?.accounts ?? []) {
    byAccount.set(entry.accountId, entry);
    if (entry.siteRepresentative) bySite.set(entry.siteId, entry);
  }
  return (item: { siteId: number; accountId: number | null }): ModelProbeBalanceSnapshot | undefined => {
    const accountRefresh = item.accountId == null ? undefined : byAccount.get(item.accountId);
    return bySite.get(item.siteId) ?? (accountRefresh?.siteId === item.siteId ? accountRefresh : undefined);
  };
}

/** Results history can contain several sweeps. Show the last recorded balance attempt per site. */
export function listLatestModelProbeBalanceRefresh(siteIds: readonly number[]): ModelProbeBalanceRefresh {
  const remaining = new Set(siteIds);
  const accounts: ModelProbeBalanceSnapshot[] = [];
  if (remaining.size === 0) return { accounts };

  const completed = listBackgroundTasks(200)
    .filter((task) => task.type === ACTIVE_MODEL_PROBE_TASK_TYPE && task.status === 'succeeded')
    .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));
  for (const task of completed) {
    const refresh = (task.result as ModelProbeRunSummary | null)?.balanceRefresh;
    const covered = new Set<number>();
    for (const entry of refresh?.accounts ?? []) {
      if (!remaining.has(entry.siteId)) continue;
      accounts.push(entry);
      covered.add(entry.siteId);
    }
    // Preserve all per-account entries in legacy snapshots for the selected sweep.
    for (const siteId of covered) remaining.delete(siteId);
    if (remaining.size === 0) break;
  }
  return { accounts };
}
