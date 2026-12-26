import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { ModelProbeConfig, ModelProbeConfigLimits, ModelProbeSite } from '../api.js';
import ModernSelect from '../components/ModernSelect.js';
import { ToastProvider } from '../components/Toast.js';
import ModelProbe from './ModelProbe.js';
import { modelProbeUserAgentPresetChoice, MODEL_PROBE_UA_SITE_CUSTOM } from './modelProbe/modelProbeTypes.js';

const { apiMock, viewport } = vi.hoisted(() => ({
  apiMock: {
    getModelProbeConfig: vi.fn(),
    getModelProbeSites: vi.fn(),
    saveModelProbeSiteConfig: vi.fn(),
    saveModelProbeConfig: vi.fn(),
  },
  viewport: { isMobile: false },
}));

vi.mock('../api.js', () => ({ api: apiMock }));
vi.mock('../components/useIsMobile.js', () => ({ useIsMobile: () => viewport.isMobile }));
// Only the settings tab is under test; probe execution/results have their own suites.
vi.mock('./modelProbe/ModelProbeRunPanel.js', () => ({ default: () => null }));
vi.mock('./modelProbe/ModelProbeResultsPanel.js', () => ({ default: () => null }));

const config: ModelProbeConfig = {
  interestPatterns: [], disabledInterestPatterns: [], prompts: ['hi'], errorKeywords: [],
  userAgents: [{ id: 'codex', label: 'Codex CLI', value: 'codex-test/1.0' }],
  defaultUserAgentId: 'codex', siteConcurrency: 1, modelConcurrency: 1,
  modelListTimeoutSec: 10, timeoutMs: 5000, maxTokens: 10, syncToRouting: false,
};
const limits: ModelProbeConfigLimits = {
  minSiteConcurrency: 1, maxSiteConcurrency: 10, minModelConcurrency: 1, maxModelConcurrency: 8,
  minModelListTimeoutSec: 1, maxModelListTimeoutSec: 60,
  minTimeoutMs: 3000, maxTimeoutMs: 60000, minMaxTokens: 1, maxMaxTokens: 4096,
  maxInterestPatterns: 50, maxInterestPatternLength: 200, maxPrompts: 50, maxErrorKeywords: 50,
  confirmTargetThreshold: 50, maxRunTargets: 300,
};

function collectText(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : collectText(child)).join('');
}

let root: ReactTestRenderer;
let sites: ModelProbeSite[];

function testId(id: string): ReactTestInstance {
  return root.root.find((node) => typeof node.type === 'string' && node.props['data-testid'] === id);
}

function headerInput(label: string, row = 1, siteName = '站点 A'): ReactTestInstance {
  return root.root.find((node) => node.type === 'input' && node.props['aria-label'] === `${label} ${row} · ${siteName}`);
}

async function changeHeader(label: string, value: string, row = 1, siteName = '站点 A') {
  await act(async () => { headerInput(label, row, siteName).props.onChange({ target: { value } }); });
}

async function clickText(text: string, scope: ReactTestInstance = root.root) {
  const button = scope.findAllByType('button').find((node) => collectText(node) === text)!;
  expect(button, `button ${text}`).toBeDefined();
  await act(async () => { await button.props.onClick(); });
}

async function selectValue(id: string, value: string) {
  const select = root.root.findAllByType(ModernSelect).find((node) => node.props['data-testid'] === id)!;
  await act(async () => { select.props.onChange(value); });
}

async function saveSite(id: number | string) {
  expect(testId(`model-probe-site-save-${id}`).props.disabled).toBe(false);
  await act(async () => { await testId(`model-probe-site-save-${id}`).props.onClick(); });
}

async function renderSettings() {
  await act(async () => { root = create(<ToastProvider><ModelProbe /></ToastProvider>); });
  await clickText('设置');
}

beforeEach(() => {
  vi.clearAllMocks();
  viewport.isMobile = false;
  sites = [
    { id: 1, name: '站点 A', url: 'https://a.example.com', platform: 'newapi', status: 'active',
      probeEndpointType: 'auto', probeUserAgent: '', modelProbeEnabled: true,
      probeHeaders: { 'x-client': 'saved-a' } },
    { id: 2, name: '站点 B', url: 'https://b.example.com', platform: 'newapi', status: 'active',
      probeEndpointType: 'auto', probeUserAgent: '', modelProbeEnabled: true, probeHeaders: {} },
  ];
  apiMock.getModelProbeConfig.mockResolvedValue({ config, limits });
  apiMock.getModelProbeSites.mockImplementation(async () => ({ sites }));
  apiMock.saveModelProbeConfig.mockImplementation(async (payload) => ({ config: payload }));
  apiMock.saveModelProbeSiteConfig.mockImplementation(async (id, payload) => {
    const saved = { ...sites.find((site) => site.id === id)!, ...payload };
    sites = sites.map((site) => site.id === id ? saved : site);
    return { site: saved };
  });
});

afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
});

describe('ModelProbe settings tab site headers', () => {
  it('shows stored pairs inside the existing site settings and marks header-only overrides', async () => {
    await renderSettings();
    expect(collectText(testId('model-probe-sites-panel'))).toContain('站点探测设置');
    expect(headerInput('请求头').props.value).toBe('x-client');
    expect(headerInput('值').props.value).toBe('saved-a');
    expect(testId('model-probe-site-save-1').props.disabled).toBe(true);
    expect(collectText(testId('model-probe-site-override-count'))).toContain('1 个站点已自定义');
    const selectors = root.root.findAllByType(ModernSelect).filter((node) => node.props['data-testid'] === 'model-probe-site-selector');
    expect(selectors).toHaveLength(1);
    expect(selectors[0].props.options[0].label).toContain('已自定义');
    expect(apiMock.getModelProbeSites).toHaveBeenCalledTimes(1);
  });

  it('uses the original save for headers, endpoint, response mode, User-Agent and participation', async () => {
    await renderSettings();
    await changeHeader('请求头', ' X-Client ');
    await changeHeader('值', 'edited-a');
    await clickText('添加请求头', testId('model-probe-site-headers-1'));
    await changeHeader('请求头', 'X-Extra', 2);
    await changeHeader('值', 'extra-value', 2);
    await clickText('添加请求头', testId('model-probe-site-headers-1')); // Empty row is ignored on save.
    await selectValue('model-probe-site-endpoint-1', 'messages');
    await selectValue('model-probe-site-stream-1', 'stream');
    await selectValue('model-probe-site-user-agent-1', modelProbeUserAgentPresetChoice('codex'));
    await act(async () => { testId('model-probe-site-participation-1').props.onChange({ target: { checked: false } }); });
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenCalledTimes(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenCalledWith(1, {
      probeEndpointType: 'messages', probeStream: true, probeUserAgent: 'codex-test/1.0', modelProbeEnabled: false,
      probeHeaders: { 'x-client': 'edited-a', 'x-extra': 'extra-value' },
    });
    expect(testId('model-probe-site-save-1').props.disabled).toBe(true);
    await act(async () => { root.unmount(); });
    await renderSettings();
    expect(headerInput('请求头').props.value).toBe('x-client');
    expect(headerInput('值').props.value).toBe('edited-a');
    expect(headerInput('值', 2).props.value).toBe('extra-value');
    expect(root.root.findAllByType(ModernSelect).find((node) => node.props['data-testid'] === 'model-probe-site-stream-1')?.props.value).toBe('stream');
    expect(testId('model-probe-site-participation-1').props.checked).toBe(false);
    await selectValue('model-probe-site-stream-1', 'non-stream');
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, expect.objectContaining({ probeStream: false }));
  });

  it('keeps site drafts isolated while switching and saving a different site', async () => {
    await renderSettings();
    await changeHeader('值', 'draft-a');
    await clickText('添加请求头', testId('model-probe-site-headers-1'));
    await changeHeader('请求头', 'x-extra', 2);
    await changeHeader('值', 'draft-extra', 2);
    await selectValue('model-probe-site-selector', '2');
    expect(testId('model-probe-site-headers-2').findAllByType('input')).toHaveLength(0);
    await clickText('添加请求头', testId('model-probe-site-headers-2'));
    await changeHeader('请求头', 'x-client', 1, '站点 B');
    await changeHeader('值', 'saved-b', 1, '站点 B');
    await saveSite(2);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(2, {
      probeEndpointType: 'auto', probeUserAgent: '', modelProbeEnabled: true,
      probeHeaders: { 'x-client': 'saved-b' },
    });
    await selectValue('model-probe-site-selector', '1');
    expect(headerInput('值').props.value).toBe('draft-a');
    expect(headerInput('值', 2).props.value).toBe('draft-extra');
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, expect.objectContaining({
      probeHeaders: { 'x-client': 'draft-a', 'x-extra': 'draft-extra' },
    }));
  });

  it.each([
    { mobile: false, firstCompletedId: 1 },
    { mobile: false, firstCompletedId: 2 },
    { mobile: true, firstCompletedId: 1 },
    { mobile: true, firstCompletedId: 2 },
  ])('keeps concurrent saves locked per site (mobile=$mobile, first completed=$firstCompletedId)', async ({ mobile, firstCompletedId }) => {
    viewport.isMobile = mobile;
    const pendingSaves = new Map<number, () => void>();
    apiMock.saveModelProbeSiteConfig.mockImplementation((id, payload) => {
      const saved = { ...sites.find((site) => site.id === id)!, ...payload };
      return new Promise<{ site: ModelProbeSite }>((resolve) => {
        pendingSaves.set(id, () => {
          sites = sites.map((site) => site.id === id ? saved : site);
          resolve({ site: saved });
        });
      });
    });
    await renderSettings();
    const visitSite = async (id: number) => {
      await selectValue('model-probe-site-selector', String(id));
    };
    const expectSiteLocked = (id: number, locked: boolean) => {
      const headers = testId(`model-probe-site-headers-${id}`);
      for (const input of headers.findAllByType('input')) expect(input.props.disabled).toBe(locked);
      for (const button of headers.findAllByType('button')) expect(button.props.disabled).toBe(locked);
      expect(testId(`model-probe-site-participation-${id}`).props.disabled).toBe(locked);
      expect(testId(`model-probe-site-user-agent-custom-${id}`).props.disabled).toBe(locked);
      for (const field of ['endpoint', 'user-agent']) {
        const select = root.root.findAllByType(ModernSelect).find((node) => node.props['data-testid'] === `model-probe-site-${field}-${id}`)!;
        expect(select.props.disabled).toBe(locked);
      }
      expect(collectText(testId(`model-probe-site-save-${id}`))).toContain(locked ? '保存中' : '保存');
      if (locked) expect(testId(`model-probe-site-save-${id}`).props.disabled).toBe(true);
    };

    for (const id of [1, 2]) {
      await visitSite(id);
      await selectValue(`model-probe-site-user-agent-${id}`, MODEL_PROBE_UA_SITE_CUSTOM);
      await act(async () => { testId(`model-probe-site-user-agent-custom-${id}`).props.onChange({ target: { value: `agent-${id}` } }); });
      if (id === 2) {
        await clickText('添加请求头', testId('model-probe-site-headers-2'));
        await changeHeader('请求头', 'x-client', 1, '站点 B');
      }
      await changeHeader('值', `pending-${id}`, 1, id === 1 ? '站点 A' : '站点 B');
      await saveSite(id);
    }
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenCalledTimes(2);
    expect(pendingSaves.size).toBe(2);
    for (const id of [1, 2]) {
      await visitSite(id);
      expectSiteLocked(id, true);
    }

    await act(async () => { pendingSaves.get(firstCompletedId)!(); });
    await visitSite(firstCompletedId);
    expectSiteLocked(firstCompletedId, false);
    expect(testId(`model-probe-site-save-${firstCompletedId}`).props.disabled).toBe(true);
    await changeHeader('值', 'new-unsaved-draft', 1, firstCompletedId === 1 ? '站点 A' : '站点 B');
    expect(testId(`model-probe-site-save-${firstCompletedId}`).props.disabled).toBe(false);

    const lastCompletedId = firstCompletedId === 1 ? 2 : 1;
    await visitSite(lastCompletedId);
    expectSiteLocked(lastCompletedId, true);
    expect(headerInput('值', 1, lastCompletedId === 1 ? '站点 A' : '站点 B').props.value).toBe(`pending-${lastCompletedId}`);
    await act(async () => { pendingSaves.get(lastCompletedId)!(); });
    expectSiteLocked(lastCompletedId, false);
    await visitSite(firstCompletedId);
    expect(headerInput('值', 1, firstCompletedId === 1 ? '站点 A' : '站点 B').props.value).toBe('new-unsaved-draft');
    expect(testId(`model-probe-site-save-${firstCompletedId}`).props.disabled).toBe(false);
  });

  it('clears persisted headers when all rows are deleted and removes the override marker', async () => {
    await renderSettings();
    await clickText('删除', testId('model-probe-site-headers-1'));
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, {
      probeEndpointType: 'auto', probeUserAgent: '', modelProbeEnabled: true, probeHeaders: {},
    });
    expect(testId('model-probe-site-headers-1').findAllByType('input')).toHaveLength(0);
    expect(testId('model-probe-site-save-1').props.disabled).toBe(true);
    expect(collectText(testId('model-probe-site-override-count'))).toContain('所有站点都使用默认设置');
  });

  it('preserves stored headers when saving changes to other site settings', async () => {
    await renderSettings();
    await selectValue('model-probe-site-endpoint-1', 'responses');
    await selectValue('model-probe-site-user-agent-1', MODEL_PROBE_UA_SITE_CUSTOM);
    await act(async () => { testId('model-probe-site-user-agent-custom-1').props.onChange({ target: { value: 'own-agent' } }); });
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, {
      probeEndpointType: 'responses', probeUserAgent: 'own-agent', modelProbeEnabled: true,
      probeHeaders: { 'x-client': 'saved-a' },
    });
  });

  it('keeps dirty site headers when the global configuration is saved', async () => {
    await renderSettings();
    await changeHeader('值', 'draft-a');
    await clickText('保存全局配置');
    expect(headerInput('值').props.value).toBe('draft-a');
    expect(testId('model-probe-site-save-1').props.disabled).toBe(false);
  });

  it('retains the edited rows after a failed save', async () => {
    await renderSettings();
    await changeHeader('值', 'retry-a');
    apiMock.saveModelProbeSiteConfig.mockRejectedValueOnce(new Error('保存失败'));
    await saveSite(1);
    expect(headerInput('值').props.value).toBe('retry-a');
    expect(testId('model-probe-site-save-1').props.disabled).toBe(false);
    expect(collectText(root.root)).toContain('保存失败');
    await saveSite(1);
    expect(testId('model-probe-site-save-1').props.disabled).toBe(true);
  });

  it.each([
    ['X-Client', 'duplicate', '不能重复'],
    ['bad name', 'value', '合法的请求头名称'],
    ['', 'orphan-value', '合法的请求头名称'],
    ['x-test', 'value\ninvalid', '不能包含换行或空字符'],
    ['x-test', 'value\rinvalid', '不能包含换行或空字符'],
    ['x-test', 'value\0invalid', '不能包含换行或空字符'],
    ['x-test\n', 'value', '合法的请求头名称'],
    ['x-test\0', 'value', '合法的请求头名称'],
  ])('blocks invalid header rows before the original save: %s', async (name, value, error) => {
    await renderSettings();
    await clickText('添加请求头', testId('model-probe-site-headers-1'));
    await changeHeader('请求头', name, 2);
    await changeHeader('值', value, 2);
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).not.toHaveBeenCalled();
    expect(collectText(root.root)).toContain(error);
    expect(headerInput('请求头', 2).props.value).toBe(name);
    expect(testId('model-probe-site-save-1').props.disabled).toBe(false);
  });

  it('saves only one key and keeps its sibling draft when changing sites', async () => {
    const profile = { accountId: 10, tokenId: 0, tokenName: '', isPrimary: true, skipReason: null,
      probeEndpointType: 'chat' as const, probeUserAgent: '', modelProbeEnabled: true, probeStream: false, probeHeaders: {} };
    sites[0]!.keys = [profile, { ...profile, tokenId: 20, tokenName: 'extra', isPrimary: false }];
    apiMock.saveModelProbeSiteConfig.mockImplementation(async (_id, payload) => ({ site: {
      ...sites[0], keys: sites[0]!.keys!.map((key) => key.tokenId === payload.tokenId ? { ...key, ...payload } : key),
    } }));
    await renderSettings();
    await selectValue('model-probe-site-stream-1-10-0', 'stream');
    await selectValue('model-probe-site-endpoint-1-10-20', 'responses');
    await saveSite('1-10-20');
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenCalledWith(1, {
      accountId: 10, tokenId: 20, probeEndpointType: 'responses', probeStream: false,
      modelProbeEnabled: true, probeHeaders: {}, probeUserAgent: '', probeClientSimulation: 'none',
    });
    await selectValue('model-probe-site-selector', '2');
    await selectValue('model-probe-site-selector', '1');
    await saveSite('1-10-0');
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, expect.objectContaining({ tokenId: 0, probeStream: true }));
  });

  it('selects a simulated client per key and disables manual User-Agent and headers', async () => {
    const profile = { accountId: 10, tokenId: 0, tokenName: '', isPrimary: true, skipReason: null,
      probeEndpointType: 'chat' as const, probeUserAgent: '', modelProbeEnabled: true, probeStream: false,
      probeHeaders: { 'x-client': 'saved-a' }, probeClientSimulation: 'none' as const };
    sites[0]!.keys = [profile];
    apiMock.saveModelProbeSiteConfig.mockImplementation(async (_id, payload) => ({ site: {
      ...sites[0], keys: sites[0]!.keys!.map((key) => key.tokenId === payload.tokenId ? { ...key, ...payload } : key),
    } }));
    await renderSettings();
    await selectValue('model-probe-site-client-simulation-1-10-0', 'codex');
    expect(collectText(testId('model-probe-site-client-simulation-note-1-10-0'))).toContain('UA 和额外请求头将由模拟配置接管');
    expect(root.root.findAllByType(ModernSelect).find((node) => node.props['data-testid'] === 'model-probe-site-user-agent-1-10-0')?.props.disabled).toBe(true);
    expect(testId('model-probe-site-headers-1-10-0').findAllByType('input').every((input) => input.props.disabled)).toBe(true);
    await saveSite('1-10-0');
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenCalledWith(1, {
      accountId: 10, tokenId: 0, probeEndpointType: 'chat', probeStream: false,
      probeUserAgent: '', modelProbeEnabled: true, probeHeaders: { 'x-client': 'saved-a' },
      probeClientSimulation: 'codex',
    });
    await selectValue('model-probe-site-client-simulation-1-10-0', 'none');
    await saveSite('1-10-0');
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, expect.objectContaining({
      accountId: 10, tokenId: 0, probeClientSimulation: 'none',
    }));
  });

  it('provides the same editor and one site selector on mobile', async () => {
    viewport.isMobile = true;
    await renderSettings();
    expect(root.root.findAllByType(ModernSelect).filter((node) => node.props['data-testid'] === 'model-probe-site-selector')).toHaveLength(1);
    await changeHeader('值', 'mobile-a');
    await selectValue('model-probe-site-selector', '2');
    await clickText('添加请求头', testId('model-probe-site-headers-2'));
    await changeHeader('请求头', 'x-mobile', 1, '站点 B');
    await changeHeader('值', 'mobile-b', 1, '站点 B');
    await saveSite(2);
    await selectValue('model-probe-site-selector', '1');
    expect(headerInput('值').props.value).toBe('mobile-a');
    await saveSite(1);
    expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, expect.objectContaining({ probeHeaders: { 'x-client': 'mobile-a' } }));
  });
});
