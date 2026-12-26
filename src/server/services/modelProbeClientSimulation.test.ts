import { describe, expect, it } from 'vitest';
import { MODEL_PROBE_CLIENT_SIMULATION_IDS } from '../../shared/modelProbeClientSimulation.js';
import { CODEX_DEFAULT_USER_AGENT } from '../shared/codexClientDefaults.js';
import { resolveModelProbeClientSimulation } from './modelProbeClientSimulation.js';

describe('model probe client simulation profiles', () => {
  it('has one profile for every supported simulated client except none', () => {
    expect(MODEL_PROBE_CLIENT_SIMULATION_IDS).toEqual(['none', 'cloudcode', 'codex', 'pi', 'antigravity']);
    for (const client of MODEL_PROBE_CLIENT_SIMULATION_IDS) {
      if (client === 'none') expect(resolveModelProbeClientSimulation(client)).toBeNull();
      else expect(resolveModelProbeClientSimulation(client)).not.toBeNull();
    }
  });

  it('uses the current lightweight fingerprints and specific identifying headers', () => {
    expect(resolveModelProbeClientSimulation('cloudcode')).toEqual({
      userAgent: 'GeminiCLI/0.31.0/unknown (win32; x64)',
      headers: { 'x-goog-api-client': 'google-genai-sdk/1.41.0 gl-node/v22.19.0' },
    });
    expect(resolveModelProbeClientSimulation('codex')).toEqual({
      userAgent: CODEX_DEFAULT_USER_AGENT,
      headers: { originator: 'codex_cli_rs', version: '0.137.0' },
    });
    expect(resolveModelProbeClientSimulation('pi')).toEqual({ userAgent: 'pi', headers: {} });
    expect(resolveModelProbeClientSimulation('antigravity')).toEqual({
      userAgent: 'antigravity/1.19.6 darwin/arm64', headers: {},
    });
  });
});
