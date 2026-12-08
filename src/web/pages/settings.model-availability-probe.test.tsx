import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Settings from './Settings.js';

const MODEL_AVAILABILITY_PROBE_CONFIRM_TEXT = '我确认我使用的中转站全部允许批量测活，如因开启此功能被中转站封号，自行负责。';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAuthInfo: vi.fn(),
    getRuntimeSettings: vi.fn(),
    getDownstreamApiKeys: vi.fn(),
    getRoutesLite: vi.fn(),
    getRuntimeDatabaseConfig: vi.fn(),
    getBrandList: vi.fn(),
    updateRuntimeSettings: vi.fn(),
    getModelTokenCandidates: vi.fn(),
    getModelProbeSites: vi.fn(),
    saveModelProbeSiteConfig: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/BrandIcon.js', () => ({
  BrandGlyph: () => null,
  InlineBrandIcon: () => null,
  getBrand: () => null,
  normalizeBrandIconKey: (icon: string) => icon,
}));

function collectText(node: ReactTestInstance): string {
  return (node.children || []).map((child) => {
    if (typeof child === 'string') return child;
    return collectText(child);
  }).join('');
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Settings model availability probe confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getAuthInfo.mockResolvedValue({ masked: 'sk-****' });
    apiMock.getRuntimeSettings.mockResolvedValue({
      checkinCron: '0 8 * * *',
      checkinScheduleMode: 'interval',
      checkinIntervalHours: 6,
      balanceRefreshCron: '0 * * * *',
      logCleanupCron: '15 4 * * *',
      logCleanupUsageLogsEnabled: true,
      logCleanupProgramLogsEnabled: true,
      logCleanupRetentionDays: 14,
      modelAvailabilityProbeEnabled: false,
      routingFallbackUnitCost: 1,
      routingWeights: {},
      adminIpAllowlist: [],
    });
    apiMock.getDownstreamApiKeys.mockResolvedValue({ items: [] });
    apiMock.getRoutesLite.mockResolvedValue([]);
    apiMock.getBrandList.mockResolvedValue({ brands: [] });
    apiMock.getRuntimeDatabaseConfig.mockResolvedValue({
      active: { dialect: 'sqlite', connection: '(default sqlite path)', ssl: false },
      saved: null,
      restartRequired: false,
    });
    apiMock.updateRuntimeSettings.mockResolvedValue({
      success: true,
      modelAvailabilityProbeEnabled: true,
    });
    apiMock.getModelTokenCandidates.mockResolvedValue({ models: {} });
    apiMock.getModelProbeSites.mockResolvedValue({ sites: [
      { id: 1, name: '站点 A', url: 'https://a.example.com', probeHeaders: { 'x-client': 'saved-a' } },
      { id: 2, name: '站点 B', url: 'https://b.example.com', probeHeaders: {} },
    ] });
    apiMock.saveModelProbeSiteConfig.mockImplementation(async (_siteId, payload) => ({ site: payload }));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('edits per-site header pairs from Settings, reloads saved values and clears all rows', async () => {
    let root!: ReactTestRenderer;
    const mount = async () => {
      await act(async () => { root = create(<MemoryRouter><ToastProvider><Settings /></ToastProvider></MemoryRouter>); });
      await flushMicrotasks();
    };
    const panel = () => root.root.find((node) => node.props['data-settings-card'] === 'model-probe-headers');
    const click = async (text: string) => {
      const button = panel().findAllByType('button').find((node) => collectText(node) === text)!;
      await act(async () => { await button.props.onClick(); });
    };
    const input = (label: string) => panel().find((node) => node.type === 'input' && node.props['aria-label'] === label);
    const change = async (label: string, value: string) => {
      await act(async () => { input(label).props.onChange({ target: { value } }); });
    };
    const select = async (value: string) => {
      await act(async () => { panel().findByType('select').props.onChange({ target: { value } }); });
    };
    try {
      await mount();
      await click('配置站点请求头');
      expect(input('请求头 1').props.value).toBe('x-client');
      expect(input('值 1').props.value).toBe('saved-a');
      await click('添加请求头');
      await change('请求头 2', 'X-Extra');
      await change('值 2', 'draft-a');
      await select('2');
      expect(panel().findAllByType('input')).toHaveLength(0);
      await click('添加请求头');
      await change('请求头 1', 'x-client');
      await change('值 1', 'saved-b');
      await click('保存站点测试请求头');
      expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(2, { probeHeaders: { 'x-client': 'saved-b' } });
      await select('1');
      expect(input('值 2').props.value).toBe('draft-a');
      await click('添加请求头'); // Entirely blank rows are ignored.
      await click('保存站点测试请求头');
      expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, { probeHeaders: { 'x-client': 'saved-a', 'x-extra': 'draft-a' } });
      await act(async () => { root.unmount(); });
      apiMock.getModelProbeSites.mockResolvedValue({ sites: [
        { id: 1, name: '站点 A', url: 'https://a.example.com', probeHeaders: { 'x-extra': 'draft-a' } },
      ] });
      await mount();
      await click('配置站点请求头');
      expect(input('值 1').props.value).toBe('draft-a');
      await click('删除');
      await click('保存站点测试请求头');
      expect(apiMock.saveModelProbeSiteConfig).toHaveBeenLastCalledWith(1, { probeHeaders: {} });
    } finally {
      root?.unmount();
    }
  });

  it.each([
    ['X-Client', 'duplicate'], ['bad name', 'value'], ['', 'orphan-value'], ['x-test', 'value\ninvalid'],
  ])('rejects invalid or duplicate header rows before saving: %s', async (name, value) => {
    let root!: ReactTestRenderer;
    try {
      await act(async () => { root = create(<MemoryRouter><ToastProvider><Settings /></ToastProvider></MemoryRouter>); });
      await flushMicrotasks();
      const panel = root.root.find((node) => node.props['data-settings-card'] === 'model-probe-headers');
      const button = (text: string) => panel.findAllByType('button').find((node) => collectText(node) === text)!;
      await act(async () => { await button('配置站点请求头').props.onClick(); });
      await act(async () => { button('添加请求头').props.onClick(); });
      await act(async () => { panel.find((node) => node.type === 'input' && node.props['aria-label'] === '请求头 2').props.onChange({ target: { value: name } }); });
      await act(async () => { panel.find((node) => node.type === 'input' && node.props['aria-label'] === '值 2').props.onChange({ target: { value } }); });
      await act(async () => { await button('保存站点测试请求头').props.onClick(); });
      expect(apiMock.saveModelProbeSiteConfig).not.toHaveBeenCalled();
    } finally { root?.unmount(); }
  });

  it('requires the exact confirmation text before enabling model availability probing', async () => {
    let root!: ReactTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter>
            <ToastProvider>
              <Settings />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const probeCard = root.root.find((node) => (
        node.type === 'div'
        && node.props['data-settings-card'] === 'model-availability-probe'
      ));
      expect(collectText(probeCard)).toContain('已关闭');
      expect(collectText(probeCard)).toContain('高风险操作');

      const toggleLabel = root.root.find((node) => (
        node.type === 'label'
        && collectText(node).includes('允许 metapi 后台主动批量测活')
      ));
      const toggle = toggleLabel.findByType('input');
      expect(toggle.props.checked).toBe(false);

      await act(async () => {
        toggle.props.onChange({ target: { checked: true } });
      });

      expect(collectText(probeCard)).toContain('待保存');

      const saveButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '保存批量测活设置'
      ));
      await act(async () => {
        saveButton.props.onClick();
      });
      await flushMicrotasks();

      expect(JSON.stringify(root.toJSON())).toContain(MODEL_AVAILABILITY_PROBE_CONFIRM_TEXT);
      expect(apiMock.updateRuntimeSettings).not.toHaveBeenCalled();

      const confirmButtonBeforeTyping = root.root.find((node) => (
        node.type === 'button'
        && collectText(node).trim() === '确认开启批量测活'
        && node.props.className === 'btn btn-danger'
      ));
      expect(confirmButtonBeforeTyping.props.disabled).toBe(true);

      const confirmInput = root.root.find((node) => (
        node.type === 'textarea'
        && node.props.placeholder === '请输入上方确认语句'
      ));
      await act(async () => {
        confirmInput.props.onChange({ target: { value: MODEL_AVAILABILITY_PROBE_CONFIRM_TEXT } });
      });

      const confirmButton = root.root.find((node) => (
        node.type === 'button'
        && collectText(node).trim() === '确认开启批量测活'
        && node.props.className === 'btn btn-danger'
      ));
      expect(confirmButton.props.disabled).toBe(false);

      await act(async () => {
        confirmButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.updateRuntimeSettings).toHaveBeenCalledWith({
        modelAvailabilityProbeEnabled: true,
      });
    } finally {
      root?.unmount();
    }
  });
});
