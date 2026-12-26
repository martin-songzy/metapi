import React, { useEffect, useMemo, useState } from 'react';
import { api, type ModelProbeSite } from '../api.js';
import CenteredModal from './CenteredModal.js';
import { useToast } from './Toast.js';
import {
  apiFormatFromProbeEndpoint,
  buildCcSwitchImportUrl,
  maskSecret,
  type CcSwitchClient,
  type CcSwitchExportDraft,
  type CcSwitchHeader,
  validateCcSwitchDraft,
} from '../ccSwitchExport.js';

type CcSwitchExportSource = {
  siteId: number;
  siteName?: string | null;
  siteUrl?: string | null;
  accountId: number;
  account?: any;
  tokenId?: number;
  tokenName?: string | null;
  model?: string | null;
  endpointUsed?: string | null;
  status?: string | null;
  userAgent?: string | null;
  headers?: Record<string, string> | null;
};

type TokenChoice = {
  id: number;
  name: string;
  token?: string;
  masked?: string;
  enabled?: boolean;
  isPrimary?: boolean;
  isDefault?: boolean;
};

type Props = {
  source: CcSwitchExportSource | null;
  onClose: () => void;
};

const CLIENT_OPTIONS: Array<{ value: CcSwitchClient; label: string }> = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'pi', label: 'Pi' },
];

function inputStyle(): React.CSSProperties {
  return {
    width: '100%',
    padding: '8px 10px',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    fontSize: 13,
    background: 'var(--color-bg)',
    color: 'var(--color-text-primary)',
  };
}

function headersFromRecord(value: Record<string, string> | null | undefined): CcSwitchHeader[] {
  return Object.entries(value || {}).map(([name, headerValue]) => ({ name, value: headerValue }));
}

function resolveModels(result: any): string[] {
  const rows = Array.isArray(result?.models) ? result.models : [];
  return Array.from(new Set(rows
    .map((row: any) => typeof row === 'string' ? row : row?.name)
    .map((value: unknown) => String(value || '').trim())
    .filter(Boolean)));
}

function resolveAccountToken(account: any): string {
  return typeof account?.apiToken === 'string' ? account.apiToken.trim() : '';
}

export default function CcSwitchExportModal({ source, onClose }: Props) {
  const open = !!source;
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [tokenChoices, setTokenChoices] = useState<TokenChoice[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [siteConfig, setSiteConfig] = useState<ModelProbeSite | null>(null);
  const [selectedTokenId, setSelectedTokenId] = useState('0');
  const [selectedTokenValue, setSelectedTokenValue] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [draft, setDraft] = useState<CcSwitchExportDraft>({
    client: 'claude',
    name: '',
    endpoint: '',
    apiKey: '',
    model: '',
    apiFormat: 'openai_chat',
    userAgent: '',
    headers: [],
    homepage: '',
    note: '',
  });
  const [review, setReview] = useState<{ errors: string[]; warnings: string[] } | null>(null);

  const selectedChoice = useMemo(
    () => tokenChoices.find((choice) => String(choice.id) === selectedTokenId),
    [selectedTokenId, tokenChoices],
  );

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setLoading(true);
    setReview(null);
    setSelectedTokenValue('');
    setSelectedTokenId(source.tokenId ? String(source.tokenId) : '0');
    setDraft({
      client: 'claude',
      name: String(source.siteName || '').trim(),
      endpoint: String(source.siteUrl || '').trim(),
      apiKey: '',
      model: String(source.model || '').trim(),
      apiFormat: apiFormatFromProbeEndpoint(source.endpointUsed),
      userAgent: String(source.userAgent || '').trim(),
      headers: headersFromRecord(source.headers),
      homepage: String(source.siteUrl || '').trim(),
      note: '',
    });

    const load = async () => {
      try {
        const [snapshot, probeSites, modelResult, tokenResult] = await Promise.all([
          source.account ? Promise.resolve(null) : api.getAccountsSnapshot(),
          api.getModelProbeSites().catch(() => ({ sites: [] })),
          api.getAccountModels(source.accountId).catch(() => ({ models: [] })),
          api.getAccountTokens(source.accountId).catch(() => []),
        ]);
        if (cancelled) return;
        const account = source.account || snapshot?.accounts?.find((item: any) => item.id === source.accountId);
        const site = (Array.isArray(probeSites?.sites) ? probeSites.sites : [])
          .find((item: ModelProbeSite) => item.id === source.siteId) || null;
        setSiteConfig(site);
        const accountToken = resolveAccountToken(account);
        const rows = Array.isArray(tokenResult) ? tokenResult : [];
        const choices: TokenChoice[] = [];
        if (accountToken) {
          choices.push({ id: 0, name: '主 Key', token: accountToken, masked: maskSecret(accountToken), isPrimary: true });
        }
        for (const row of rows) {
          if (!row?.id) continue;
          choices.push({
            id: Number(row.id),
            name: String(row.name || `Key #${row.id}`),
            masked: String(row.tokenMasked || ''),
            enabled: row.enabled !== false && row.valueStatus !== 'masked_pending',
            isDefault: row.isDefault === true,
          });
        }
        let effectiveTokenId = source.tokenId;
        if (source.tokenId !== undefined) {
          const forced = choices.find((choice) => choice.id === source.tokenId);
          if (!forced && source.tokenId !== 0) {
            choices.push({ id: source.tokenId, name: source.tokenName || `Key #${source.tokenId}`, enabled: true });
          }
        } else {
          const preferred = choices.find((choice) => choice.isPrimary)
            || choices.find((choice) => choice.isDefault && choice.enabled !== false)
            || choices.find((choice) => choice.enabled !== false);
          effectiveTokenId = preferred?.id ?? 0;
        }
        setSelectedTokenId(String(effectiveTokenId ?? 0));
        setTokenChoices(choices);
        setModels(resolveModels(modelResult));
        const selectedKeyProfile = site?.keys?.find((key) =>
          key.accountId === source.accountId && key.tokenId === (effectiveTokenId ?? 0),
        );
        const initialHeaders = source.headers || selectedKeyProfile?.probeHeaders || site?.probeHeaders || {};
        setDraft((current) => ({
          ...current,
          endpoint: current.endpoint || String(site?.url || '').trim(),
          homepage: current.homepage || String(site?.url || '').trim(),
          apiFormat: apiFormatFromProbeEndpoint(source.endpointUsed || selectedKeyProfile?.probeEndpointType || site?.probeEndpointType),
          userAgent: current.userAgent || String(selectedKeyProfile?.probeUserAgent || site?.probeUserAgent || '').trim(),
          headers: current.headers.length > 0 ? current.headers : headersFromRecord(initialHeaders),
          apiKey: current.apiKey || (effectiveTokenId && effectiveTokenId > 0 ? '' : accountToken),
          model: current.model || resolveModels(modelResult)[0] || '',
        }));
      } catch (error: any) {
        if (!cancelled) toast.error(error?.message || '加载导出配置失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [source, toast]);

  useEffect(() => {
    if (!open || !selectedChoice) return;
    if (selectedChoice.token) {
      setSelectedTokenValue(selectedChoice.token);
      setDraft((current) => ({ ...current, apiKey: selectedChoice.token || '' }));
      return;
    }
    let cancelled = false;
    setTokenLoading(true);
    setSelectedTokenValue('');
    void api.getAccountTokenValue(selectedChoice.id)
      .then((result: any) => {
        if (cancelled) return;
        const value = String(result?.token || '').trim();
        setSelectedTokenValue(value);
        setDraft((current) => ({ ...current, apiKey: value }));
      })
      .catch((error: any) => {
        if (!cancelled) {
          setSelectedTokenValue('');
          setDraft((current) => ({ ...current, apiKey: '' }));
          toast.error(error?.message || '无法读取所选 Key');
        }
      })
      .finally(() => { if (!cancelled) setTokenLoading(false); });
    return () => { cancelled = true; };
  }, [open, selectedChoice, toast]);

  const effectiveProbeConfig = siteConfig;
  const statusWarning = source && source.status && source.status !== 'supported'
    ? `当前模型探测状态为“${source.status}”，导入后不保证可以正常使用。`
    : '';
  const handleTokenChange = (value: string) => {
    setSelectedTokenId(value);
    const keyProfile = siteConfig?.keys?.find((key) =>
      key.accountId === source?.accountId && key.tokenId === Number(value),
    );
    const profile = keyProfile || siteConfig;
    if (!profile) return;
    setDraft((current) => ({
      ...current,
      apiFormat: apiFormatFromProbeEndpoint(profile.probeEndpointType),
      userAgent: profile.probeUserAgent || '',
      headers: headersFromRecord(profile.probeHeaders),
    }));
    setReview(null);
  };

  const updateDraft = <K extends keyof CcSwitchExportDraft>(key: K, value: CcSwitchExportDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setReview(null);
  };

  const runValidation = () => {
    const result = validateCcSwitchDraft(draft);
    const warnings = statusWarning ? [...result.warnings, statusWarning] : result.warnings;
    const reviewResult = { errors: result.errors, warnings };
    if (reviewResult.errors.length === 0 && reviewResult.warnings.length === 0) {
      setReview(null);
      launchImport();
      return;
    }
    setReview(reviewResult);
  };

  const launchImport = () => {
    const result = validateCcSwitchDraft(draft);
    if (result.errors.length > 0) {
      setReview(result);
      return;
    }
    window.location.assign(buildCcSwitchImportUrl(draft));
    onClose();
  };

  const modelOptions = Array.from(new Set([draft.model, ...models].map((model) => model.trim()).filter(Boolean)));
  const displayedWarnings = review?.warnings || [];

  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      title="导出到 CC Switch"
      maxWidth={760}
      bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      closeOnEscape
    >
      {loading ? (
        <div style={{ padding: 28, textAlign: 'center' }}><span className="spinner spinner-sm" /> 正在读取站点配置...</div>
      ) : (
        <>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.6 }}>
            导出的是上游站点本身的配置，不经过 Metapi。API Key 和请求头会通过本机 CC Switch deeplink 传递。
          </div>
          <label>
            <div style={{ fontSize: 12, marginBottom: 5 }}>目标客户端</div>
            <select style={inputStyle()} value={draft.client} onChange={(event) => updateDraft('client', event.target.value as CcSwitchClient)}>
              {CLIENT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>Provider 名称</div>
              <input style={inputStyle()} value={draft.name} onChange={(event) => updateDraft('name', event.target.value)} />
            </label>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>API Key</div>
              <select
                style={inputStyle()}
                value={selectedTokenId}
                onChange={(event) => handleTokenChange(event.target.value)}
                disabled={tokenChoices.length === 0}
              >
                      {tokenChoices.length === 0 ? <option value="0">没有可用 Key</option> : null}
                {tokenChoices.map((choice) => (
                  <option key={choice.id} value={String(choice.id)} disabled={choice.enabled === false}>
                    {choice.name} · {choice.masked || '读取中'}{choice.enabled === false ? '（不可用）' : ''}
                  </option>
                ))}
              </select>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, marginTop: 6 }}>
                <input
                  type={showApiKey ? 'text' : 'password'}
                  style={inputStyle()}
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.apiKey}
                  onChange={(event) => updateDraft('apiKey', event.target.value)}
                  aria-label="API Key"
                />
                <button type="button" className="btn btn-ghost" style={{ border: '1px solid var(--color-border)' }} onClick={() => setShowApiKey((visible) => !visible)}>
                  {showApiKey ? '隐藏' : '显示'}
                </button>
              </div>
              <div style={{ fontSize: 11, color: tokenLoading ? 'var(--color-warning)' : 'var(--color-text-muted)', marginTop: 4 }}>
                {tokenLoading ? '正在读取 Key...' : selectedTokenValue ? `来源：${maskSecret(selectedTokenValue)}（可手动修改）` : '未读取到完整 Key，可手动填写'}
              </div>
            </label>
          </div>
          <label>
            <div style={{ fontSize: 12, marginBottom: 5 }}>API 地址</div>
            <input style={inputStyle()} value={draft.endpoint} onChange={(event) => updateDraft('endpoint', event.target.value)} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>模型</div>
              <input list="cc-switch-export-models" style={inputStyle()} value={draft.model} onChange={(event) => updateDraft('model', event.target.value)} />
              <datalist id="cc-switch-export-models">{modelOptions.map((model) => <option key={model} value={model} />)}</datalist>
            </label>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>接口类型</div>
              <select style={inputStyle()} value={draft.apiFormat} onChange={(event) => updateDraft('apiFormat', event.target.value as CcSwitchExportDraft['apiFormat'])}>
                <option value="openai_chat">OpenAI Chat Completions</option>
                <option value="openai_responses">OpenAI Responses</option>
                <option value="anthropic">Anthropic Messages</option>
              </select>
            </label>
          </div>
          <label>
            <div style={{ fontSize: 12, marginBottom: 5 }}>User-Agent</div>
            <input style={inputStyle()} value={draft.userAgent} onChange={(event) => updateDraft('userAgent', event.target.value)} />
          </label>
          <div>
            <div style={{ fontSize: 12, marginBottom: 6 }}>请求头</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {draft.headers.map((header, index) => (
                <div key={`${index}-${header.name}`} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6 }}>
                  <input style={inputStyle()} placeholder="请求头名称" value={header.name} onChange={(event) => {
                    const next = [...draft.headers]; next[index] = { ...next[index], name: event.target.value }; updateDraft('headers', next);
                  }} />
                  <input style={inputStyle()} placeholder="请求头值" value={header.value} onChange={(event) => {
                    const next = [...draft.headers]; next[index] = { ...next[index], value: event.target.value }; updateDraft('headers', next);
                  }} />
                  <button type="button" className="btn btn-link btn-link-danger" onClick={() => updateDraft('headers', draft.headers.filter((_, itemIndex) => itemIndex !== index))}>删除</button>
                </div>
              ))}
            </div>
            <button type="button" className="btn btn-ghost" style={{ marginTop: 7, border: '1px solid var(--color-border)' }} onClick={() => updateDraft('headers', [...draft.headers, { name: '', value: '' }])}>+ 添加请求头</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>Homepage</div>
              <input style={inputStyle()} value={draft.homepage} onChange={(event) => updateDraft('homepage', event.target.value)} />
            </label>
            <label>
              <div style={{ fontSize: 12, marginBottom: 5 }}>备注</div>
              <input style={inputStyle()} value={draft.note} onChange={(event) => updateDraft('note', event.target.value)} />
            </label>
          </div>
          {effectiveProbeConfig?.probeEndpointType === 'auto' && (
            <div className="alert alert-info" style={{ margin: 0 }}>站点接口类型为 auto，已按约定默认使用 Chat Completions；你仍可以手动修改。</div>
          )}
          {review && (
            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 12, background: 'var(--color-bg)' }}>
              {review.errors.length > 0 && <div className="alert alert-error" style={{ marginBottom: review.warnings.length ? 8 : 0 }}><strong>发现错误，暂时不能导入：</strong><ul style={{ margin: '6px 0 0 18px' }}>{review.errors.map((item) => <li key={item}>{item}</li>)}</ul></div>}
              {displayedWarnings.length > 0 && <div className="alert alert-warning" style={{ margin: 0 }}><strong>导入前提醒：</strong><ul style={{ margin: '6px 0 0 18px' }}>{displayedWarnings.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
            </div>
          )}
        </>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
        {review && review.errors.length === 0 && displayedWarnings.length > 0 ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setReview(null)}>返回编辑</button>
            <button type="button" className="btn btn-primary" onClick={launchImport}>继续导入 CC Switch</button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={loading || tokenLoading} onClick={runValidation}>检查并导入 CC Switch</button>
        )}
      </div>
    </CenteredModal>
  );
}

export type { CcSwitchExportSource };
