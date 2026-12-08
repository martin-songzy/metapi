import React, { useState } from 'react';
import { api, type ModelProbeSite } from '../../api.js';
import ResponsiveFormGrid from '../../components/ResponsiveFormGrid.js';

type HeaderRow = { name: string; value: string };

function rowsToHeaders(rows: HeaderRow[]): Record<string, string> {
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.name.trim() && !row.value.trim()) continue;
    const name = row.name.trim().toLowerCase();
    if (/[\r\n]/.test(row.name) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) {
      throw new Error('请填写合法的请求头名称');
    }
    if (/[\r\n\0]/.test(row.value)) throw new Error('请求头的值不能包含换行或空字符');
    if (seen.has(name)) throw new Error('请求头名称不能重复（不区分大小写）');
    seen.add(name);
    entries.push([name, row.value]);
  }
  return Object.fromEntries(entries);
}

export default function ModelProbeHeadersPanel({ inputStyle, onToast }: {
  inputStyle: React.CSSProperties;
  onToast: (kind: 'success' | 'error', message: string) => void;
}) {
  const [sites, setSites] = useState<ModelProbeSite[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [drafts, setDrafts] = useState<Record<string, HeaderRow[]>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const rows = drafts[selectedId] ?? [];

  const loadSites = async () => {
    setLoading(true);
    try {
      const result = await api.getModelProbeSites();
      setSites(result.sites);
      setSelectedId(String(result.sites[0]?.id ?? ''));
      setDrafts(Object.fromEntries(result.sites.map((site) => [String(site.id),
        Object.entries(site.probeHeaders ?? {}).map(([name, value]) => ({ name, value })),
      ])));
    } catch (error) {
      onToast('error', (error as Error).message || '读取站点请求头失败');
    } finally {
      setLoading(false);
    }
  };

  const setRows = (next: HeaderRow[]) => setDrafts((current) => ({ ...current, [selectedId]: next }));
  const save = async () => {
    let probeHeaders: Record<string, string>;
    try {
      probeHeaders = rowsToHeaders(rows);
    } catch (error) {
      onToast('error', (error as Error).message);
      return;
    }
    setSaving(true);
    try {
      const result = await api.saveModelProbeSiteConfig(Number(selectedId), { probeHeaders });
      setRows(Object.entries(result.site.probeHeaders).map(([name, value]) => ({ name, value })));
      onToast('success', '站点测试请求头已保存');
    } catch (error) {
      onToast('error', (error as Error).message || '保存站点请求头失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card" style={{ padding: 20 }} data-settings-card="model-probe-headers">
      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>模型可用性测试请求头</div>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
        按站点为手动测试和后台测活添加额外请求头，仅用于模型测试请求。请求自带的鉴权等同名头优先；User-Agent 沿用测试专用设置的优先级。
        删除全部行后保存即可清空该站点配置。
      </p>
      {sites === null ? (
        <button className="btn btn-secondary" onClick={loadSites} disabled={loading}>
          {loading ? '加载中...' : '配置站点请求头'}
        </button>
      ) : sites.length === 0 ? <div>暂无站点，请先添加站点。</div> : (
        <>
          <label>站点
            <select aria-label="测试请求头站点" style={inputStyle} value={selectedId} disabled={saving}
              onChange={(event) => setSelectedId(event.target.value)}>
              {sites.map((site) => <option key={site.id} value={String(site.id)}>{site.name} · {site.url}</option>)}
            </select>
          </label>
          {rows.map((row, index) => (
            <div key={index} style={{ marginTop: 10 }}>
              <ResponsiveFormGrid>
                <label>请求头
                  <input aria-label={`请求头 ${index + 1}`} style={inputStyle} value={row.name} disabled={saving}
                    placeholder="例如 x-client-name"
                    onChange={(event) => setRows(rows.map((entry, i) => i === index ? { ...entry, name: event.target.value } : entry))} />
                </label>
                <label>值
                  <input aria-label={`值 ${index + 1}`} style={inputStyle} value={row.value} disabled={saving}
                    autoComplete="off" placeholder="请求头的值"
                    onChange={(event) => setRows(rows.map((entry, i) => i === index ? { ...entry, value: event.target.value } : entry))} />
                </label>
              </ResponsiveFormGrid>
              <button className="btn btn-secondary" aria-label={`删除请求头 ${index + 1}`} disabled={saving}
                onClick={() => setRows(rows.filter((_, i) => i !== index))}>删除</button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
            <button className="btn btn-secondary" disabled={saving} onClick={() => setRows([...rows, { name: '', value: '' }])}>添加请求头</button>
            <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? '保存中...' : '保存站点测试请求头'}</button>
          </div>
        </>
      )}
    </div>
  );
}
