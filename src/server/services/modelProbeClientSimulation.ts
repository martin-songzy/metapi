import type { ModelProbeClientSimulation } from '../../shared/modelProbeClientSimulation.js';
import { CODEX_CLIENT_VERSION, CODEX_DEFAULT_USER_AGENT } from '../shared/codexClientDefaults.js';
import {
  GEMINI_CLI_GOOGLE_API_CLIENT,
  GEMINI_CLI_USER_AGENT,
} from './oauth/geminiCliProvider.js';
import { ANTIGRAVITY_MODELS_USER_AGENT } from './oauth/antigravityProvider.js';

type SimulatedClient = Exclude<ModelProbeClientSimulation, 'none'>;

export type ModelProbeClientSimulationProfile = {
  userAgent: string;
  /** Only client-identifying headers; authentication remains owned by the probe transport. */
  headers: Readonly<Record<string, string>>;
};

/**
 * Lightweight static profiles, looked up once per probe target. Keep client
 * fingerprints here so updating a version or adding a header is a local change.
 * The Pi integration currently has no project-owned native fingerprint, so its
 * profile uses only a conservative `pi` User-Agent marker rather than inventing
 * version-specific headers.
 */
const PROFILES: Record<SimulatedClient, ModelProbeClientSimulationProfile> = {
  cloudcode: {
    userAgent: GEMINI_CLI_USER_AGENT,
    headers: { 'x-goog-api-client': GEMINI_CLI_GOOGLE_API_CLIENT },
  },
  codex: {
    userAgent: CODEX_DEFAULT_USER_AGENT,
    headers: { originator: 'codex_cli_rs', version: CODEX_CLIENT_VERSION },
  },
  pi: {
    userAgent: 'pi',
    headers: {},
  },
  antigravity: {
    userAgent: ANTIGRAVITY_MODELS_USER_AGENT,
    headers: {},
  },
};

export function resolveModelProbeClientSimulation(
  client: ModelProbeClientSimulation,
): ModelProbeClientSimulationProfile | null {
  return client === 'none' ? null : PROFILES[client];
}
