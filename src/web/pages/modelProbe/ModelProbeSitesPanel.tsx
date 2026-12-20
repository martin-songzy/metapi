import React, { useMemo, useState } from 'react';
import { api, type ModelProbeKeyProfile, type ModelProbeSite, type ModelProbeUserAgentPreset } from '../../api.js';
import { useToast } from '../../components/Toast.js';
import { MobileCard } from '../../components/MobileCard.js';
import ModernSelect from '../../components/ModernSelect.js';
import ResponsiveFilterPanel from '../../components/ResponsiveFilterPanel.js';
import {
  createModelProbeHeaderRow, MODEL_PROBE_UA_SITE_CUSTOM, modelProbeEndpointOptions,
  normalizeModelProbeEndpointType, siteConfigPayloadFromDraft, siteDraftEquals,
  siteDraftFromSite, siteUserAgentOptions, type ModelProbeSiteDraft,
} from './modelProbeTypes.js';

type Props = {
  sites: ModelProbeSite[];
  userAgents: ModelProbeUserAgentPreset[];
  isMobile: boolean;
  onSaved: (site: ModelProbeSite) => void;
};

const inputStyle: React.CSSProperties = {
  width: '100%', minWidth: 0, padding: '7px 9px', border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-sm)', background: 'var(--color-bg)', color: 'var(--color-text-primary)', fontSize: 13,
};
const rowStyle: React.CSSProperties = { display: 'grid', alignItems: 'center', gap: 8, minWidth: 0 };
const muted: React.CSSProperties = { fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.6 };
const endpointOptions = modelProbeEndpointOptions();

export function siteHasProbeOverride(site: ModelProbeSite): boolean {
  return (site.keys ?? [site]).some((key) => key.modelProbeEnabled === false || key.probeStream === true
    || normalizeModelProbeEndpointType(key.probeEndpointType) !== 'auto'
    || !!key.probeUserAgent?.trim() || Object.keys(key.probeHeaders ?? {}).length > 0)
    || (site.disabledProbeModels?.length ?? 0) > 0;
}

export default function ModelProbeSitesPanel({ sites, userAgents, isMobile, onSaved }: Props) {
  const toast = useToast();
  const [keyword, setKeyword] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number>();
  // Keep only unsaved edits. A sibling's save replaces the site but must not reset them.
  const [drafts, setDrafts] = useState<Record<string, ModelProbeSiteDraft>>({});
  const [saving, setSaving] = useState<Record<number, string>>({});
  const [modelSaving, setModelSaving] = useState<Record<string, boolean>>({});
  const userAgentOptions = useMemo(() => siteUserAgentOptions(userAgents), [userAgents]);
  const filtered = sites.filter((site) => `${site.name} ${site.url} ${site.platform}`.toLowerCase().includes(keyword.trim().toLowerCase()));
  const selected = filtered.find((site) => site.id === selectedId) ?? filtered[0];
  const overrides = sites.filter(siteHasProbeOverride).length;
  const filter = <input type="search" data-testid="model-probe-site-keyword" style={inputStyle} value={keyword}
    onChange={(event) => setKeyword(event.target.value)} placeholder="按站点名 / 地址 / 平台搜索" />;

  function renderKey(site: ModelProbeSite, key?: ModelProbeKeyProfile) {
    const id = key ? `${site.id}-${key.accountId}-${key.tokenId}` : String(site.id);
    const name = key ? (key.isPrimary ? '主 Key' : key.tokenName || `Key #${key.tokenId}`) : site.name;
    const saved = siteDraftFromSite(key ?? site, userAgents);
    const draft = drafts[id] ?? saved;
    const locked = !!saving[site.id];
    const update = (patch: Partial<ModelProbeSiteDraft>) => setDrafts((prev) => ({
      ...prev, [id]: { ...(prev[id] ?? saved), ...patch },
    }));
    const save = async () => {
      if (locked) return;
      setSaving((prev) => ({ ...prev, [site.id]: id }));
      try {
        const payload = siteConfigPayloadFromDraft(draft, userAgents, site.probeStream === true);
        if (key) Object.assign(payload, { accountId: key.accountId, tokenId: key.tokenId, probeStream: draft.probeStream });
        const response = await api.saveModelProbeSiteConfig(site.id, payload);
        onSaved(response.site);
        setDrafts(({ [id]: _saved, ...rest }) => rest);
        toast.success(`已保存 ${name} 的探测设置`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '保存失败');
      } finally {
        setSaving(({ [site.id]: _done, ...rest }) => rest);
      }
    };
    const custom = draft.userAgentChoice === MODEL_PROBE_UA_SITE_CUSTOM;
    const title = (
      <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <strong style={{ overflowWrap: 'anywhere' }}>{name}</strong>
        {key && <span style={muted}>账号 #{key.accountId}{key.tokenId ? ` · Key #${key.tokenId}` : ''}</span>}
        {key?.skipReason && <span className="badge badge-warning">{key.skipReason === 'disabled' ? '令牌已停用' : '凭据不可用'}</span>}
      </span>
    );
    const saveButton = (
      <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }}
        data-testid={`model-probe-site-save-${id}`} disabled={locked || siteDraftEquals(saved, draft)} onClick={() => void save()}>
        {saving[site.id] === id ? '保存中…' : '保存'}
      </button>
    );
    const fields = (
      <section data-testid={`model-probe-key-${id}`} style={rowStyle}>
        <div style={{ ...rowStyle, gridTemplateColumns: 'auto minmax(0, 1fr) minmax(0, 1fr)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
            <input type="checkbox" data-testid={`model-probe-site-participation-${id}`} checked={draft.modelProbeEnabled}
              disabled={locked} onChange={(event) => update({ modelProbeEnabled: event.target.checked })} />参与检测
          </label>
          <div title="接口类型"><ModernSelect data-testid={`model-probe-site-endpoint-${id}`} size="sm" disabled={locked}
            options={endpointOptions} value={draft.probeEndpointType} onChange={(value) => update({ probeEndpointType: normalizeModelProbeEndpointType(value) })} /></div>
          <div title="探测响应方式"><ModernSelect data-testid={`model-probe-site-stream-${id}`} size="sm" disabled={locked}
            value={draft.probeStream ? 'stream' : 'non-stream'} onChange={(value) => update({ probeStream: value === 'stream' })}
            options={[{ value: 'non-stream', label: '非流式' }, { value: 'stream', label: '流式' }]} /></div>
        </div>
        <div style={{ ...rowStyle, gridTemplateColumns: custom ? 'auto minmax(0, 1fr) minmax(0, 2fr)' : 'auto minmax(0, 1fr)' }}>
          <span style={muted}>{isMobile ? 'UA' : 'User-Agent'}</span>
          <ModernSelect data-testid={`model-probe-site-user-agent-${id}`} size="sm" disabled={locked} options={userAgentOptions}
            value={draft.userAgentChoice} onChange={(value) => update({ userAgentChoice: value })} />
          {custom && <input type="text" data-testid={`model-probe-site-user-agent-custom-${id}`} style={inputStyle} disabled={locked}
            value={draft.customUserAgent} placeholder="留空表示继承全局默认 UA" onChange={(event) => update({ customUserAgent: event.target.value })} />}
        </div>
        {custom && !draft.customUserAgent.trim() && <div style={muted} data-testid={`model-probe-site-user-agent-blank-${id}`}>留空保存后将继承全局 User-Agent。</div>}
        <div data-testid={`model-probe-site-headers-${id}`} style={rowStyle}>
          {draft.probeHeaderRows.map((row, index) => {
            const editRow = (patch: Partial<typeof row>) => update({
              probeHeaderRows: draft.probeHeaderRows.map((entry) => entry.id === row.id ? { ...entry, ...patch } : entry),
            });
            return (
              <div key={row.id} style={{ ...rowStyle, gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr) auto' }}>
                <input aria-label={`请求头 ${index + 1} · ${name}`} style={inputStyle} value={row.name} placeholder="请求头名称" disabled={locked}
                  onChange={(event) => editRow({ name: event.target.value })} />
                <input aria-label={`值 ${index + 1} · ${name}`} style={inputStyle} value={row.value} autoComplete="off" placeholder="请求头的值" disabled={locked}
                  onChange={(event) => editRow({ value: event.target.value })} />
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`删除请求头 ${index + 1} · ${name}`} disabled={locked}
                  onClick={() => update({ probeHeaderRows: draft.probeHeaderRows.filter((entry) => entry.id !== row.id) })}>删除</button>
              </div>
            );
          })}
          <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} disabled={locked}
            onClick={() => update({ probeHeaderRows: [...draft.probeHeaderRows, createModelProbeHeaderRow()] })}>添加请求头</button>
        </div>
      </section>
    );
    if (isMobile) return <MobileCard key={id} compact title={title} headerActions={saveButton}>{fields}</MobileCard>;
    return (
      <div key={id} style={{ ...rowStyle, padding: '12px 0', borderTop: '1px solid var(--color-border)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{title}{saveButton}</div>
        {fields}
      </div>
    );
  }

  async function toggleModel(site: ModelProbeSite, modelName: string, enabled: boolean) {
    const key = `${site.id}:${modelName}`;
    setModelSaving((current) => ({ ...current, [key]: true }));
    try {
      const result = await api.setModelProbeModelDisabled(site.id, modelName, !enabled);
      onSaved({ ...site, disabledProbeModels: result.disabledProbeModels });
      toast.success(enabled ? `已恢复测试：${modelName}` : `已停止测试：${modelName}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '模型测试设置保存失败');
    } finally {
      setModelSaving((current) => { const { [key]: _done, ...rest } = current; return rest; });
    }
  }

  function renderModelTestSettings(site: ModelProbeSite) {
    return (
      <section data-testid={`model-probe-disabled-models-${site.id}`} style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--color-border)' }}>
        <strong style={{ fontSize: 13 }}>模型级别测试开关</strong>
        <p style={muted}>关闭后仅跳过该站点该模型的主动探测，不影响其他站点或路由。列表来自本地模型目录和已有探测记录。</p>
        {(site.probeModels ?? []).length === 0 ? <p style={muted}>暂无本地已知模型；完成一次测试后即可设置。</p> : (
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(240px, 1fr))', gap: 6 }}>
            {(site.probeModels ?? []).map((modelName) => {
              const disabled = (site.disabledProbeModels ?? []).includes(modelName);
              const key = `${site.id}:${modelName}`;
              return (
                <label key={modelName} data-testid={`model-probe-model-toggle-${site.id}-${encodeURIComponent(modelName)}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '5px 8px', border: '1px solid var(--color-border)', borderRadius: 6 }}>
                  <input type="checkbox" aria-label={`测试模型 ${modelName}`} checked={!disabled} disabled={!!modelSaving[key]}
                    onChange={(event) => void toggleModel(site, modelName, event.target.checked)} />
                  <span title={modelName} style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}>{modelName}</span>
                  <span style={muted}>{modelSaving[key] ? '保存中…' : disabled ? '已禁用' : '参与'}</span>
                </label>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="card" data-testid="model-probe-sites-panel" style={{ padding: isMobile ? 12 : 18 }}>
      <strong>站点探测设置</strong>
      <p style={muted}>选择站点后，可分别设置优先账号下每把 Key 的接口类型、探测响应方式和请求头。网页和 Telegram 共用这些设置。关闭检测后会跳过该 Key 的目录和模型请求。<br />
        UA 留空即继承全局。如需不发送 UA，请将全局默认值设为「自定义 / 不发送」。额外请求头仅用于模型测试，请求自带的鉴权头优先。</p>
      <ResponsiveFilterPanel isMobile={isMobile} mobileOpen={filterOpen} onMobileOpen={() => setFilterOpen(true)}
        onMobileClose={() => setFilterOpen(false)} mobileTitle="筛选站点" mobileContent={filter} desktopContent={filter} />
      <div data-testid="model-probe-site-selector-layout" style={{ ...rowStyle, marginTop: 10 }}>
        {selected ? <>
          <ModernSelect data-testid="model-probe-site-selector" size="sm" value={String(selected.id)} onChange={(value) => setSelectedId(Number(value))}
            options={filtered.map((site) => ({ value: String(site.id), label: site.name + (site.modelProbeEnabled === false
              ? ' ● 不参与检测' : siteHasProbeOverride(site) ? ' ● 已自定义' : '') }))} />
          <div style={muted} data-testid="model-probe-site-override-count">
            {overrides ? `${overrides} 个站点已自定义（下拉中标 ●）` : '所有站点都使用默认设置'}
          </div>
          <div data-testid={`model-probe-site-config-${selected.id}`}>
            <div style={{ ...muted, overflowWrap: 'anywhere', marginBottom: 6 }}>
              {selected.platform} · {selected.url}
              {selected.status && selected.status !== 'active' && <span className="badge badge-warning" data-testid={`model-probe-site-inactive-${selected.id}`}>站点已停用，探测时跳过</span>}
            </div>
            {selected.keys === undefined ? renderKey(selected) : selected.keys.length
              ? selected.keys.map((key) => renderKey(selected, key))
              : <p style={muted}>没有可用账号，请先在连接管理中检查账号状态和 Key。</p>}
            {renderModelTestSettings(selected)}
          </div>
        </> : <div className="empty-state-title">没有匹配的站点</div>}
      </div>
    </div>
  );
}
