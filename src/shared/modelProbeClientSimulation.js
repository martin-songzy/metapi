/**
 * Model-probe request clients that can be simulated for one key.
 *
 * This is shared by the API contract and settings UI so the client vocabulary
 * cannot drift between the two. Add a new id here, a matching profile in
 * `src/server/services/modelProbeClientSimulation.ts`, and coverage for it.
 */
export const MODEL_PROBE_CLIENT_SIMULATION_IDS = ['none', 'cloudcode', 'codex', 'pi', 'antigravity'];

export const MODEL_PROBE_CLIENT_SIMULATION_OPTIONS = [
  { value: 'none', label: '不模拟' },
  { value: 'cloudcode', label: 'Cloud Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'pi', label: 'Pi' },
  { value: 'antigravity', label: 'Anti-Gravity' },
];

/**
 * Unknown persisted values and old backups safely fall back to no simulation.
 * API requests still use a strict enum and reject unknown values.
 * @param {unknown} value
 * @returns {'none' | 'cloudcode' | 'codex' | 'pi' | 'antigravity'}
 */
export function normalizeModelProbeClientSimulation(value) {
  return MODEL_PROBE_CLIENT_SIMULATION_IDS.find((candidate) => candidate === value) ?? 'none';
}
