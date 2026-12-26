export declare const MODEL_PROBE_CLIENT_SIMULATION_IDS: readonly ['none', 'cloudcode', 'codex', 'pi', 'antigravity'];
export type ModelProbeClientSimulation = (typeof MODEL_PROBE_CLIENT_SIMULATION_IDS)[number];

export declare const MODEL_PROBE_CLIENT_SIMULATION_OPTIONS: readonly [
  { readonly value: 'none'; readonly label: '不模拟' },
  { readonly value: 'cloudcode'; readonly label: 'Cloud Code' },
  { readonly value: 'codex'; readonly label: 'Codex' },
  { readonly value: 'pi'; readonly label: 'Pi' },
  { readonly value: 'antigravity'; readonly label: 'Anti-Gravity' },
];

export declare function normalizeModelProbeClientSimulation(value: unknown): ModelProbeClientSimulation;
