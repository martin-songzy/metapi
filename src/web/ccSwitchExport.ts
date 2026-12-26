export type CcSwitchClient = 'claude' | 'codex' | 'pi';

export type CcSwitchHeader = {
  name: string;
  value: string;
};

export type CcSwitchExportDraft = {
  client: CcSwitchClient;
  name: string;
  endpoint: string;
  apiKey: string;
  model: string;
  apiFormat: 'anthropic' | 'openai_chat' | 'openai_responses';
  userAgent: string;
  headers: CcSwitchHeader[];
  homepage: string;
  note: string;
};

export type CcSwitchValidation = {
  errors: string[];
  warnings: string[];
};

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function clean(value: string): string {
  return value.trim();
}

export function normalizeEndpoint(value: string): string {
  return clean(value).replace(/\/+$/, '');
}

export function headersToRecord(headers: CcSwitchHeader[]): Record<string, string> {
  return Object.fromEntries(
    headers
      .map((header) => [clean(header.name), clean(header.value)] as const)
      .filter(([name, value]) => name && value),
  );
}

export function validateCcSwitchDraft(draft: CcSwitchExportDraft): CcSwitchValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = clean(draft.name);
  const endpoint = normalizeEndpoint(draft.endpoint);
  const apiKey = clean(draft.apiKey);

  if (!name) errors.push('Provider 名称不能为空');
  if (!endpoint) {
    errors.push('API 地址不能为空');
  } else {
    try {
      const url = new URL(endpoint);
      if (!['http:', 'https:'].includes(url.protocol)) errors.push('API 地址必须使用 http 或 https');
    } catch {
      errors.push('API 地址格式不正确');
    }
  }
  if (!apiKey) errors.push('API Key 不能为空');
  if (draft.client === 'pi' && (apiKey.startsWith('!') || /^\$\{?[A-Z_][A-Z0-9_]*\}?$/.test(apiKey))) {
    errors.push('Pi 的 CC Switch 链接不接受命令或环境变量形式的 API Key，请填写完整 Key');
  }
  if (draft.client === 'pi' && !clean(draft.model)) errors.push('Pi 必须选择或填写一个模型');
  if (/[\r\n]/.test(draft.userAgent)) errors.push('User-Agent 不能包含换行');

  const homepage = clean(draft.homepage);
  if (homepage) {
    try {
      const url = new URL(homepage);
      if (!['http:', 'https:'].includes(url.protocol)) errors.push('Homepage 必须使用 http 或 https');
    } catch {
      errors.push('Homepage 地址格式不正确');
    }
  }

  const seen = new Set<string>();
  for (const header of draft.headers) {
    const headerName = clean(header.name);
    const headerValue = clean(header.value);
    if (!headerName && !headerValue) continue;
    if (!headerName || !HEADER_NAME_RE.test(headerName)) {
      errors.push(`请求头名称无效：${headerName || '（空）'}`);
      continue;
    }
    if (!headerValue) errors.push(`请求头“${headerName}”的值不能为空`);
    if (/[\r\n]/.test(headerValue)) errors.push(`请求头“${headerName}”的值不能包含换行`);
    const lower = headerName.toLowerCase();
    if (seen.has(lower)) errors.push(`请求头重复：${headerName}`);
    seen.add(lower);
  }

  const hasHeaders = draft.headers.some((header) => clean(header.name) || clean(header.value));
  const hasUserAgent = !!clean(draft.userAgent);
  if (draft.client === 'pi' && (hasHeaders || hasUserAgent)) {
    warnings.push('Pi 的 deeplink 导入不一定能保存自定义请求头和 User-Agent，继续导入后这些字段可能不生效。');
  } else if (draft.client === 'codex' && hasUserAgent) {
    warnings.push('Codex 会把 User-Agent 按请求头传入；具体是否生效取决于当前 Codex 版本。');
  }
  if (draft.client !== 'claude' && hasHeaders) {
    warnings.push('自定义请求头会按目标客户端的配置格式写入，部分特殊请求头可能被客户端忽略。');
  }

  return { errors, warnings };
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function addParam(params: URLSearchParams, key: string, value: string | undefined): void {
  if (value !== undefined && value !== '') params.set(key, value);
}

function buildClaudeConfig(draft: CcSwitchExportDraft): Record<string, unknown> {
  const headers = headersToRecord(draft.headers);
  if (draft.userAgent.trim()) headers['User-Agent'] = draft.userAgent.trim();
  const env: Record<string, string> = {};
  if (Object.keys(headers).length > 0) {
    env.ANTHROPIC_CUSTOM_HEADERS = Object.entries(headers)
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
  }
  return { env };
}

function buildCodexConfig(draft: CcSwitchExportDraft): Record<string, unknown> {
  const headers = headersToRecord(draft.headers);
  if (draft.userAgent.trim()) headers['User-Agent'] = draft.userAgent.trim();
  const provider: Record<string, unknown> = {
    name: draft.name.trim(),
    base_url: normalizeEndpoint(draft.endpoint),
    wire_api: draft.apiFormat === 'openai_chat' ? 'chat' : 'responses',
    requires_openai_auth: true,
  };
  if (Object.keys(headers).length > 0) provider.http_headers = headers;
  return {
    model_provider: 'custom',
    ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
    model_providers: { custom: provider },
  };
}

function buildPiConfig(draft: CcSwitchExportDraft): Record<string, unknown> {
  const api = draft.apiFormat === 'anthropic'
    ? 'anthropic'
    : draft.apiFormat === 'openai_chat'
      ? 'openai-completions'
      : 'openai-responses';
  return {
    name: draft.name.trim(),
    baseUrl: normalizeEndpoint(draft.endpoint),
    apiKey: draft.apiKey.trim(),
    api,
    models: [{ id: draft.model.trim(), name: draft.model.trim() }],
  };
}

export function buildCcSwitchImportUrl(draft: CcSwitchExportDraft): string {
  const params = new URLSearchParams();
  params.set('resource', 'provider');
  params.set('app', draft.client);
  params.set('name', draft.name.trim());
  addParam(params, 'endpoint', normalizeEndpoint(draft.endpoint));
  addParam(params, 'apiKey', draft.apiKey.trim());
  addParam(params, 'model', draft.model.trim());
  addParam(params, 'apiFormat', draft.apiFormat);
  addParam(params, 'homepage', draft.homepage.trim());
  addParam(params, 'notes', draft.note.trim());

  const config = draft.client === 'claude'
    ? buildClaudeConfig(draft)
    : draft.client === 'codex'
      ? buildCodexConfig(draft)
      : buildPiConfig(draft);
  params.set('config', encodeBase64Utf8(JSON.stringify(config)));
  params.set('configFormat', 'json');
  return `ccswitch://v1/import?${params.toString()}`;
}

export function apiFormatFromProbeEndpoint(endpoint: string | null | undefined): CcSwitchExportDraft['apiFormat'] {
  const value = String(endpoint || '').toLowerCase();
  if (value === 'messages' || value.includes('/messages') || value.includes('anthropic')) return 'anthropic';
  if (value === 'responses' || value.includes('/responses')) return 'openai_responses';
  if (value === 'chat' || value.includes('completions') || value.includes('/chat')) return 'openai_chat';
  return 'openai_chat';
}

export function maskSecret(value: string): string {
  const text = value.trim();
  if (text.length <= 8) return text ? '••••••••' : '未设置';
  return `${text.slice(0, 4)}••••${text.slice(-4)}`;
}
