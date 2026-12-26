import { describe, expect, it } from 'vitest';
import {
  apiFormatFromProbeEndpoint,
  buildCcSwitchImportUrl,
  validateCcSwitchDraft,
  type CcSwitchExportDraft,
} from './ccSwitchExport.js';

const baseDraft: CcSwitchExportDraft = {
  client: 'claude',
  name: 'Demo Site',
  endpoint: 'https://example.com/v1/',
  apiKey: 'sk-test',
  model: 'gpt-5',
  apiFormat: 'openai_responses',
  userAgent: 'metapi-test/1.0',
  headers: [{ name: 'x-test', value: 'yes' }],
  homepage: 'https://example.com',
  note: '',
};

describe('ccSwitchExport', () => {
  it('maps auto to chat and keeps the other probe endpoint mappings', () => {
    expect(apiFormatFromProbeEndpoint('auto')).toBe('openai_chat');
    expect(apiFormatFromProbeEndpoint('chat')).toBe('openai_chat');
    expect(apiFormatFromProbeEndpoint('messages')).toBe('anthropic');
    expect(apiFormatFromProbeEndpoint('responses')).toBe('openai_responses');
    expect(apiFormatFromProbeEndpoint('/v1/responses')).toBe('openai_responses');
    expect(apiFormatFromProbeEndpoint('/v1/messages')).toBe('anthropic');
    expect(apiFormatFromProbeEndpoint('/v1/chat/completions')).toBe('openai_chat');
  });

  it('rejects malformed fields but only warns about client compatibility', () => {
    const result = validateCcSwitchDraft({
      ...baseDraft,
      client: 'pi',
      model: '',
      headers: [{ name: 'bad header', value: '' }],
    });
    expect(result.errors).toEqual(expect.arrayContaining([
      'Pi 必须选择或填写一个模型',
      '请求头名称无效：bad header',
    ]));
    expect(result.warnings.some((item) => item.includes('Pi'))).toBe(true);
  });

  it('builds the official ccswitch v1 provider deeplink', () => {
    const url = new URL(buildCcSwitchImportUrl(baseDraft));
    expect(url.protocol).toBe('ccswitch:');
    expect(url.host).toBe('v1');
    expect(url.pathname).toBe('/import');
    expect(url.searchParams.get('resource')).toBe('provider');
    expect(url.searchParams.get('app')).toBe('claude');
    expect(url.searchParams.get('endpoint')).toBe('https://example.com/v1');
    expect(url.searchParams.get('apiFormat')).toBe('openai_responses');
    expect(url.searchParams.get('configFormat')).toBe('json');
    expect(url.searchParams.get('homepage')).toBe('https://example.com');
    expect(url.searchParams.get('notes')).toBeNull();
    expect(url.searchParams.get('config')).toBeTruthy();
  });

  it('keeps Pi imports to one model and includes Codex header configuration', () => {
    const pi = new URL(buildCcSwitchImportUrl({ ...baseDraft, client: 'pi' }));
    const piConfig = JSON.parse(atob(pi.searchParams.get('config') || ''));
    expect(pi.searchParams.get('app')).toBe('pi');
    expect(pi.searchParams.get('model')).toBe('gpt-5');
    expect(piConfig.models).toEqual([{ id: 'gpt-5', name: 'gpt-5' }]);
    expect(piConfig.models).toHaveLength(1);

    const codex = new URL(buildCcSwitchImportUrl({ ...baseDraft, client: 'codex' }));
    const codexConfig = JSON.parse(atob(codex.searchParams.get('config') || ''));
    expect(codex.searchParams.get('app')).toBe('codex');
    expect(codexConfig.model_providers.custom.http_headers['x-test']).toBe('yes');
    expect(codexConfig.model_providers.custom.http_headers['User-Agent']).toBe('metapi-test/1.0');
  });
});
