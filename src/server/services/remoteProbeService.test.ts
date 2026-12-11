import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listConnectionManagementSiteIds: vi.fn(),
  getBackgroundTask: vi.fn(),
  listBackgroundTasks: vi.fn(() => []),
  listActiveModelProbeResults: vi.fn(),
  previewActiveModelProbe: vi.fn(),
  queueActiveModelProbe: vi.fn(),
}));
vi.mock('./connectionManagementSiteScopeService.js', () => ({
  listConnectionManagementSiteIds: mocks.listConnectionManagementSiteIds,
}));
vi.mock('./backgroundTaskService.js', () => ({
  getBackgroundTask: mocks.getBackgroundTask,
  listBackgroundTasks: mocks.listBackgroundTasks,
}));
vi.mock('./modelProbeRunService.js', () => ({
  ACTIVE_MODEL_PROBE_TASK_TYPE: 'active-model-probe',
  listActiveModelProbeResults: mocks.listActiveModelProbeResults,
  previewActiveModelProbe: mocks.previewActiveModelProbe,
  queueActiveModelProbe: mocks.queueActiveModelProbe,
}));

import { getRemoteProbeStatus, getRemoteProbeTargets, runRemoteProbe } from './remoteProbeService.js';

const balanceRefresh = { accounts: [
  { accountId: 11, siteId: 1, status: 'refreshed', balance: 0, refreshedAt: '2026-08-21T02:30:00Z', reason: null },
  { accountId: 22, siteId: 2, status: 'failed', balance: null, refreshedAt: null, reason: '余额刷新失败，显示历史金额' },
] };
const completed = { id: 'balance-task', status: 'succeeded', result: { balanceRefresh } };
const rows = [
  { siteId: 1, siteName: 'A', accountId: 11, modelName: 'gpt-a', status: 'supported', balance: 999, tokenName: '', isPrimary: true, latencyMs: 1, checkedAt: null },
  { siteId: 2, siteName: 'B', accountId: 22, modelName: 'gpt-b', status: 'supported', balance: 12, tokenName: '', isPrimary: true, latencyMs: 1, checkedAt: null },
  { siteId: 1, siteName: 'A', accountId: 33, modelName: 'gpt-old', status: 'supported', balance: 50, tokenName: '', isPrimary: true, latencyMs: 1, checkedAt: null },
];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.listConnectionManagementSiteIds.mockResolvedValue([1, 2]);
  mocks.previewActiveModelProbe.mockResolvedValue({ sites: [{ siteId: 1 }, { siteId: 2 }], totalModels: 2 });
  mocks.queueActiveModelProbe.mockReturnValue({ task: { id: completed.id } });
  mocks.getBackgroundTask.mockReturnValue(completed);
  mocks.listActiveModelProbeResults.mockResolvedValue({ items: rows, total: rows.length });
});

describe('remote probe targets', () => {
  it('returns sites from the scoped active-probe preview and passes explicit site selections through', async () => {
    mocks.previewActiveModelProbe.mockResolvedValue({
      sites: [{ siteId: 2, siteName: 'connected', models: ['gpt-a'] }],
      totalModels: 1,
    });

    const all = await getRemoteProbeTargets({ includeModels: true });
    expect(all.sites).toEqual([{
      siteId: 2,
      siteName: 'connected',
      platform: '',
      status: 'active',
      modelCount: 1,
      models: ['gpt-a'],
    }]);
    expect(all.summary.totalSites).toBe(1);
    expect(mocks.previewActiveModelProbe).toHaveBeenCalledWith(undefined);

    await getRemoteProbeTargets({ siteIds: [2], includeModels: false });
    expect(mocks.previewActiveModelProbe).toHaveBeenLastCalledWith({ siteIds: [2] });
  });
});

describe('remote probe balance snapshots', () => {
  it('returns the same per-account snapshot from synchronous run and status without starting more work', async () => {
    const result = await runRemoteProbe({ siteIds: 'all' });
    expect(result.status).toBe('completed');
    expect(result.balanceRefresh).toEqual(balanceRefresh);
    expect(result.available).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: 11, balance: 0, balanceRefreshStatus: 'refreshed' }),
      expect.objectContaining({ accountId: 22, balance: 12, balanceRefreshStatus: 'failed' }),
      expect.objectContaining({ accountId: 33, balance: 50, balanceRefreshStatus: null }),
    ]));
    // Another task may have changed the JOINed balance since this task finished.
    mocks.listActiveModelProbeResults.mockResolvedValue({ items: rows.map((row) => ({ ...row, balance: 777 })), total: rows.length });
    const status = await getRemoteProbeStatus(completed.id);
    expect(status.balanceRefresh).toEqual(result.balanceRefresh);
    expect(status.available?.find((row) => row.accountId === 11)).toMatchObject({ balance: 0, balanceRefreshStatus: 'refreshed' });
    expect(status.available?.find((row) => row.accountId === 22)).toMatchObject({ balance: 777, balanceRefreshStatus: 'failed' });
    await getRemoteProbeStatus(completed.id);
    expect(mocks.queueActiveModelProbe).toHaveBeenCalledTimes(1);
  });

  it('uses only live results from this task and labels the source of a fallback site balance', async () => {
    const snapshot = { ...completed, result: {
      results: [rows[0]],
      balanceRefresh: { accounts: [{ ...balanceRefresh.accounts[0], accountId: 44, accountUsername: 'wallet', siteRepresentative: true }] },
      skippedKeys: [{ siteId: 1, siteName: 'A', tokenId: 19, tokenName: 'slow', message: '获取模型列表超时' }],
    } };
    mocks.getBackgroundTask.mockReturnValue(snapshot);

    const result = await runRemoteProbe({ siteIds: 'all' });
    const status = await getRemoteProbeStatus(completed.id);
    expect(result.summary).toMatchObject({ totalProbed: 1, supported: 1 });
    expect(status.available).toEqual(result.available);
    expect(result.available).toEqual([expect.objectContaining({
      modelName: 'gpt-a', accountId: 11, balance: 0, balanceRefreshStatus: 'refreshed',
      balanceSourceAccountId: 44, balanceSourceAccountUsername: 'wallet',
    })]);
    expect(result.skippedKeys).toEqual(snapshot.result.skippedKeys);
    expect(mocks.listActiveModelProbeResults).not.toHaveBeenCalled();

    mocks.listConnectionManagementSiteIds.mockResolvedValue([2]);
    expect((await getRemoteProbeStatus(completed.id)).available).toEqual([]);

    mocks.getBackgroundTask.mockReturnValue({ ...snapshot, result: { ...snapshot.result, results: [] } });
    expect((await getRemoteProbeStatus(completed.id)).available).toEqual([]);
    expect(mocks.listActiveModelProbeResults).not.toHaveBeenCalled();
  });

  it('keeps async start immediate and reports completed only when the runner has settled', async () => {
    mocks.getBackgroundTask.mockReturnValue({ id: completed.id, status: 'running', result: null });
    const queued = await runRemoteProbe({ siteIds: [1], waitForCompletion: false });
    expect(queued).toMatchObject({ status: 'running', taskId: completed.id });
    expect(await getRemoteProbeStatus(completed.id)).toMatchObject({ status: 'running' });
    expect(mocks.listActiveModelProbeResults).not.toHaveBeenCalled();
    mocks.getBackgroundTask.mockReturnValue(completed);
    expect(await getRemoteProbeStatus(completed.id)).toMatchObject({ status: 'completed', balanceRefresh });
    expect(mocks.queueActiveModelProbe).toHaveBeenCalledTimes(1);
  });

  it('waits in synchronous mode while the runner is refreshing balances', async () => {
    vi.useFakeTimers();
    try {
      mocks.getBackgroundTask.mockReturnValue({ id: completed.id, status: 'running', result: null });
      const pending = runRemoteProbe({ siteIds: 'all' });
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.listActiveModelProbeResults).not.toHaveBeenCalled();
      mocks.getBackgroundTask.mockReturnValue(completed);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ status: 'completed', balanceRefresh });
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns balance failure information even when no models are supported', async () => {
    mocks.listActiveModelProbeResults.mockResolvedValue({ items: rows.map((row) => ({ ...row, status: 'unsupported' })), total: rows.length });
    const result = await runRemoteProbe({ siteIds: 'all' });
    expect(result.available).toEqual([]);
    expect(result.balanceRefresh?.accounts[1].status).toBe('failed');
  });

  it('does not read all historical results for an empty sweep', async () => {
    mocks.previewActiveModelProbe.mockResolvedValue({ sites: [], totalModels: 0 });
    mocks.getBackgroundTask.mockReturnValue({ ...completed, result: { balanceRefresh: { accounts: [] } } });
    const run = await runRemoteProbe({ siteIds: 'all' });
    const status = await getRemoteProbeStatus(completed.id);
    expect(run.available).toEqual([]);
    expect(status.available).toEqual([]);
    expect(mocks.listActiveModelProbeResults).not.toHaveBeenCalled();
  });
});
