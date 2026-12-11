import { eq } from 'drizzle-orm';

import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import { compileInterestPatterns } from './modelInterestFilter.js';
import { DEFAULT_MODEL_PROBE_PROMPTS } from './modelProbePrompts.js';

export type ModelProbeUserAgentPreset = { id: string; label: string; value: string };

export type ModelProbeConfig = {
  interestPatterns: string[];
  /**
   * Patterns present in `interestPatterns` but switched OFF for the next sweep.
   *
   * A DISABLE list, not an enable list, so a newly added pattern is active by
   * default and an operator can narrow a sweep ("only opus this time") without
   * deleting regexes they will want back. Same shape as `site_disabled_models`.
   *
   * Entries that no longer appear in `interestPatterns` are dropped on normalize,
   * so deleting a pattern and re-adding it does not resurrect it switched off.
   */
  disabledInterestPatterns: string[];
  prompts: string[];
  userAgents: ModelProbeUserAgentPreset[];
  defaultUserAgentId: string;
  errorKeywords: string[];
  /** How many SITES are probed at the same time. */
  siteConcurrency: number;
  /** How many MODELS within one site are probed at the same time. */
  modelConcurrency: number;
  modelListTimeoutSec: number;
  timeoutMs: number;
  maxTokens: number;
  syncToRouting: boolean;
};

/**
 * The patterns a sweep actually filters on.
 *
 * One helper rather than an inline filter at each call site: several places branch
 * on "are there any patterns at all?" to decide whether to fall back to probing
 * everything, and those branches reading `interestPatterns.length` while discovery
 * compiled the enabled subset is exactly how "all patterns off" would come to mean
 * "probe every model" instead of "probe nothing".
 */
export function resolveEnabledInterestPatterns(config: ModelProbeConfig): string[] {
  if (config.disabledInterestPatterns.length === 0) return config.interestPatterns;
  const disabled = new Set(config.disabledInterestPatterns);
  return config.interestPatterns.filter((pattern) => !disabled.has(pattern));
}

export const MODEL_PROBE_CONFIG_SETTING_KEY = 'model_probe_config_v1';

/**
 * The two concurrency axes.
 *
 * Split from a single flat `concurrency` (which capped ALL site×model probes in
 * one pool) because one number could not express "fan out across sites, but stay
 * gentle inside any one site" — relays tolerate parallel DIFFERENT-site traffic
 * far better than a burst against their own channel pool for one group.
 *
 * Worst-case in-flight requests are `siteConcurrency × modelConcurrency`
 * (currently ≤ 50 × 8 = 400), and every one spends real quota — the UI hint says
 * so. Legacy stored configs carry the old single `concurrency`; normalize maps it
 * to `modelConcurrency`, which never increases the old burst rate (old flat N ≥
 * new per-site N), while sites pick up the new default of 5.
 *
 * The site ceiling must stay ≥ the contract's (`probeSiteConcurrencySchema` in
 * `contracts/modelProbePayloads.ts`): a UI value the route rejects is a setting
 * the operator can type but never save. A test pins the two equal.
 */
export const MODEL_PROBE_MIN_SITE_CONCURRENCY = 1;
export const MODEL_PROBE_MAX_SITE_CONCURRENCY = 50;
export const MODEL_PROBE_DEFAULT_SITE_CONCURRENCY = 5;
export const MODEL_PROBE_MIN_MODEL_CONCURRENCY = 1;
export const MODEL_PROBE_MAX_MODEL_CONCURRENCY = 8;
/** Deprecated alias of `MODEL_PROBE_MAX_MODEL_CONCURRENCY`, kept for imports. */
export const MODEL_PROBE_MAX_CONCURRENCY = MODEL_PROBE_MAX_MODEL_CONCURRENCY;
export const MODEL_PROBE_MIN_MODEL_LIST_TIMEOUT_SEC = 1;
export const MODEL_PROBE_MAX_MODEL_LIST_TIMEOUT_SEC = 60;
export const MODEL_PROBE_MIN_TIMEOUT_MS = 3_000;
export const MODEL_PROBE_MAX_TIMEOUT_MS = 60_000;

/**
 * Output-token budget for one probe request.
 *
 * Raised from a hard-coded 8 because that budget manufactured false
 * `empty_content` verdicts: the cap counts every token the model emits, so a model
 * that opens with a short preamble — or any reasoning model, whose thinking tokens
 * are billed against this same budget — hit the ceiling before producing a single
 * character of visible content. The probe then saw a protocol-shaped reply with no
 * extractable text and reported 「未确定」, which reads as "could not tell" when the
 * real answer was "the model works, we just cut it off".
 *
 * 64 is the default rather than something larger because a sweep pays this per
 * model on real quota, and 64 is comfortably past the truncation cliff for ordinary
 * chat models while staying negligible in cost. It is deliberately NOT enough for
 * every reasoning model — some spend hundreds of thinking tokens before any content
 * — and no fixed value would be, which is exactly why this is configurable now. An
 * operator seeing `empty_content` on reasoning models should raise it.
 */
export const MODEL_PROBE_MIN_MAX_TOKENS = 1;
export const MODEL_PROBE_MAX_MAX_TOKENS = 4_096;
export const MODEL_PROBE_DEFAULT_MAX_TOKENS = 64;

/**
 * Probe User-Agent presets are defined here rather than reused from
 * `codexClientFamily` / `proxy-core` header helpers on purpose. That table
 * classifies *inbound* client requests, which is the opposite direction from an
 * *outbound* probe UA, and reaching into proxy-core internals for a settings
 * default would add a cross-boundary dependency the drift check guards. The
 * tradeoff: these version strings can drift from the proxy's own defaults and
 * must be refreshed by hand.
 */
const DEFAULT_USER_AGENT_PRESETS: readonly ModelProbeUserAgentPreset[] = [
  { id: 'claude-code', label: 'Claude Code', value: 'claude-cli/2.1.63 (external, cli)' },
  { id: 'codex-cli', label: 'Codex CLI', value: 'codex_cli_rs/0.20.0' },
  { id: 'custom', label: '自定义 / 不发送', value: '' },
];

/**
 * Model-absence semantics ONLY.
 *
 * This list is the ONE thing that promotes an upstream failure to `unsupported`,
 * and `unsupported` is the only verdict that writes persistent state — including
 * `site_disabled_models` on the unattended post-refresh path, which is keyed by
 * SITE rather than by account and never auto-clears. So an account-level or
 * transient phrase here would mark every probed model at a rate-limited or
 * out-of-balance site unavailable for every account on it. That is why
 * billing/capacity/permission wording (insufficient, quota, rate limit, 余额不足,
 * 当前分组上游负载已饱和, 无权限) is deliberately absent.
 *
 * What `classifySuccessfulProbeResponse` actually does, stated so this comment
 * cannot drift from it again: it consults this list on EVERY failure shape it
 * recognizes — a top-level `error`, a non-JSON body, and a protocol-shaped body
 * with no usable content — and only a hit yields `unsupported`. An unmatched
 * failure yields `inconclusive`, which by construction can never disable a model.
 * An earlier revision returned `unsupported` for any top-level `error` before
 * reaching the list at all, which made this narrowing ineffective on the
 * commonest relay error shape; that branch is now keyword-gated.
 *
 * Two properties of the matching itself, both load-bearing for a CJK list like
 * this one:
 *
 * - It matches DECODED text, so a keyword written here in characters still hits an
 *   upstream that emits `\uXXXX`. Python escapes non-ASCII by default, so the
 *   five CJK entries below would otherwise never have matched such a relay.
 * - On the top-level-error branch it searches the ANNOUNCED ERROR only, not the
 *   whole body, so a keyword appearing in a model name or an echoed prompt cannot
 *   promote an account-level error to `unsupported`. The other branches have no
 *   error to scope to and still search the whole body.
 */
const DEFAULT_ERROR_KEYWORDS: readonly string[] = [
  'no available channel',
  '无可用渠道',
  'no such model',
  'model not found',
  'model_not_found',
  '模型不存在',
  '模型不可用',
  '不支持的模型',
];

export function getDefaultModelProbeConfig(): ModelProbeConfig {
  return {
    interestPatterns: [],
    disabledInterestPatterns: [],
    prompts: [...DEFAULT_MODEL_PROBE_PROMPTS],
    userAgents: DEFAULT_USER_AGENT_PRESETS.map((preset) => ({ ...preset })),
    defaultUserAgentId: DEFAULT_USER_AGENT_PRESETS[0]!.id,
    errorKeywords: [...DEFAULT_ERROR_KEYWORDS],
    siteConcurrency: MODEL_PROBE_DEFAULT_SITE_CONCURRENCY,
    modelConcurrency: 1,
    modelListTimeoutSec: 10,
    timeoutMs: 15_000,
    maxTokens: MODEL_PROBE_DEFAULT_MAX_TOKENS,
    syncToRouting: false,
  };
}

export const MODEL_PROBE_MAX_PROMPT_COUNT = 50;
export const MODEL_PROBE_MAX_PROMPT_LENGTH = 2_000;
export const MODEL_PROBE_MAX_ERROR_KEYWORD_COUNT = 50;
export const MODEL_PROBE_MAX_ERROR_KEYWORD_LENGTH = 200;
export const MODEL_PROBE_MAX_USER_AGENT_PRESET_COUNT = 20;

/**
 * `caseInsensitive` follows how each list is consumed downstream.
 *
 * Error keywords are matched by lowercasing both sides, so case-only variants
 * really are duplicates there. Prompts and interest patterns are compared
 * exactly: `chooseModelProbePrompt` dedupes prompts case-sensitively, and for
 * regexes a lowercased key would conflate semantically opposite sources —
 * `^\d+$` vs `^\D+$`, `\b` vs `\B`, `\w` vs `\W`, `\s` vs `\S` — silently
 * dropping one of a pair.
 *
 * The caps bound a hand-edited settings row the same way the Zod contract bounds
 * an API payload, so neither path can grow the list without limit. They are
 * opt-in because `interestPatterns` must stay untruncated here: its 50/200 caps
 * belong to `compileInterestPatterns`, which *rejects* at save time, and
 * silently dropping the 51st entry first would hide that violation.
 */
function normalizeStringList(
  value: unknown,
  fallback: string[],
  options: { caseInsensitive: boolean; maxCount?: number; maxLength?: number },
): string[] {
  const maxCount = options.maxCount ?? Number.POSITIVE_INFINITY;
  const maxLength = options.maxLength ?? Number.POSITIVE_INFINITY;
  if (!Array.isArray(value)) return fallback;

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) continue;
    const dedupeKey = options.caseInsensitive ? trimmed.toLowerCase() : trimmed;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push(trimmed);
    if (normalized.length >= maxCount) break;
  }
  return normalized;
}

/**
 * Only real numbers and numeric strings count. Blanket `Number(value)` would
 * turn `null`, `''`, `[]` and `false` into 0 and then clamp them to the minimum,
 * so a hand-edited row with a null timeout would silently become the 3s floor
 * instead of falling back to the documented default.
 */
function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  let numeric: number;
  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    numeric = Number(value.trim());
  } else {
    return fallback;
  }

  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

function normalizeUserAgentPresets(value: unknown, fallback: ModelProbeUserAgentPreset[]): ModelProbeUserAgentPreset[] {
  if (!Array.isArray(value)) return fallback;

  const presets: ModelProbeUserAgentPreset[] = [];
  const seenIds = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const label = typeof record.label === 'string' ? record.label.trim() : '';
    const rawValue = typeof record.value === 'string' ? record.value.trim() : '';
    presets.push({ id, label: label || id, value: rawValue });
    if (presets.length >= MODEL_PROBE_MAX_USER_AGENT_PRESET_COUNT) break;
  }

  return presets.length > 0 ? presets : fallback;
}

/**
 * Single canonical normalizer. Every read and write funnels through it so a
 * hand-edited settings row, a legacy row and an API payload all converge on the
 * same shape, and so clamping cannot be bypassed by writing straight to
 * `settings`.
 */
export function normalizeModelProbeConfig(input: unknown): ModelProbeConfig {
  const defaults = getDefaultModelProbeConfig();
  const record = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};

  const userAgents = normalizeUserAgentPresets(record.userAgents, defaults.userAgents);
  const requestedDefaultId = typeof record.defaultUserAgentId === 'string'
    ? record.defaultUserAgentId.trim()
    : '';
  const knownIds = new Set(userAgents.map((preset) => preset.id));
  const defaultUserAgentId = [requestedDefaultId, defaults.defaultUserAgentId, userAgents[0]?.id]
    .find((candidate): candidate is string => Boolean(candidate) && knownIds.has(candidate as string))
    ?? '';
  const interestPatterns = normalizeStringList(record.interestPatterns, defaults.interestPatterns, {
    caseInsensitive: false,
  });

  return {
    // Left uncapped on purpose: compileInterestPatterns owns the 50/200 limits
    // and reports them as save-time rejections.
    interestPatterns,
    // Narrowed to patterns that still exist: a stale entry would silently switch
    // off a DIFFERENT pattern later if the same text were added back.
    disabledInterestPatterns: normalizeStringList(record.disabledInterestPatterns, defaults.disabledInterestPatterns, {
      caseInsensitive: false,
    }).filter((pattern) => interestPatterns.includes(pattern)),
    prompts: normalizeStringList(record.prompts, defaults.prompts, {
      caseInsensitive: false,
      maxCount: MODEL_PROBE_MAX_PROMPT_COUNT,
      maxLength: MODEL_PROBE_MAX_PROMPT_LENGTH,
    }),
    userAgents,
    defaultUserAgentId,
    errorKeywords: normalizeStringList(record.errorKeywords, defaults.errorKeywords, {
      caseInsensitive: true,
      maxCount: MODEL_PROBE_MAX_ERROR_KEYWORD_COUNT,
      maxLength: MODEL_PROBE_MAX_ERROR_KEYWORD_LENGTH,
    }),
    siteConcurrency: clampInteger(
      record.siteConcurrency,
      MODEL_PROBE_MIN_SITE_CONCURRENCY,
      MODEL_PROBE_MAX_SITE_CONCURRENCY,
      defaults.siteConcurrency,
    ),
    // Legacy alias: rows saved before the split carry a single `concurrency`,
    // which capped the flat site×model pool. Mapping it to the per-site axis can
    // only SHRINK the old burst rate (flat N ≥ per-site N), never grow it — the
    // new sites axis takes its own default instead, which is the intended
    // behaviour change rather than a silent migration surprise.
    modelConcurrency: clampInteger(
      record.modelConcurrency ?? record.concurrency,
      MODEL_PROBE_MIN_MODEL_CONCURRENCY,
      MODEL_PROBE_MAX_MODEL_CONCURRENCY,
      defaults.modelConcurrency,
    ),
    modelListTimeoutSec: clampInteger(
      record.modelListTimeoutSec,
      MODEL_PROBE_MIN_MODEL_LIST_TIMEOUT_SEC,
      MODEL_PROBE_MAX_MODEL_LIST_TIMEOUT_SEC,
      defaults.modelListTimeoutSec,
    ),
    timeoutMs: clampInteger(
      record.timeoutMs,
      MODEL_PROBE_MIN_TIMEOUT_MS,
      MODEL_PROBE_MAX_TIMEOUT_MS,
      defaults.timeoutMs,
    ),
    maxTokens: clampInteger(
      record.maxTokens,
      MODEL_PROBE_MIN_MAX_TOKENS,
      MODEL_PROBE_MAX_MAX_TOKENS,
      defaults.maxTokens,
    ),
    syncToRouting: record.syncToRouting === true,
  };
}

/**
 * Reads the single JSON settings row. Probe configuration stays fully usable when
 * `PROXY_ROUTING_ENABLED=false`: nothing here touches the routing stack
 * (tokenRouter, route refresh/decision/cooldown, the `token_routes` /
 * `route_channels` tables).
 *
 * A test asserts that over this file's own import list. That is a per-file check,
 * not a transitive-closure one — see `modelProbeRunService.ts` for why the closure
 * claim would be false.
 */
export async function loadModelProbeConfig(): Promise<ModelProbeConfig> {
  const row = await db.select()
    .from(schema.settings)
    .where(eq(schema.settings.key, MODEL_PROBE_CONFIG_SETTING_KEY))
    .get();
  if (!row?.value) {
    return getDefaultModelProbeConfig();
  }

  try {
    return normalizeModelProbeConfig(JSON.parse(row.value));
  } catch {
    return getDefaultModelProbeConfig();
  }
}

/**
 * Thrown when a submitted interest pattern cannot compile or breaks the shared
 * caps. Separate from a generic Error so an API route can map it to 400 instead
 * of a 500: it is caller-fixable input, not a server fault.
 */
export class ModelProbeConfigValidationError extends Error {
  readonly invalidPatterns: ReadonlyArray<{ source: string; reason: string }>;

  constructor(message: string, invalidPatterns: ReadonlyArray<{ source: string; reason: string }>) {
    super(message);
    this.name = 'ModelProbeConfigValidationError';
    this.invalidPatterns = invalidPatterns;
  }
}

export function isModelProbeConfigValidationError(error: unknown): error is ModelProbeConfigValidationError {
  return error instanceof ModelProbeConfigValidationError;
}

/**
 * Replaces the WHOLE config: any field the caller omits is reset to its default,
 * not merged with what is stored. An API route must therefore load the current
 * config and spread the incoming patch over it, because passing a partial body
 * straight through here would silently wipe the untouched fields.
 *
 * Validates interest patterns before persisting. A stored regex that cannot
 * compile would silently shrink the probe target set on every later run, so a
 * bad pattern is rejected at write time while the caller can still fix it.
 */
export async function saveModelProbeConfig(input: unknown): Promise<ModelProbeConfig> {
  const next = normalizeModelProbeConfig(input);

  const compiled = compileInterestPatterns(next.interestPatterns);
  if (compiled.invalid.length > 0) {
    const details = compiled.invalid
      .map((entry) => `"${entry.source}" (${entry.reason})`)
      .join('; ');
    throw new ModelProbeConfigValidationError(
      `Invalid model interest pattern: ${details}`,
      compiled.invalid,
    );
  }

  await upsertSetting(MODEL_PROBE_CONFIG_SETTING_KEY, next);
  return next;
}

/**
 * A per-site User-Agent override always wins: sites differ in what upstream
 * WAFs accept, and the global preset is only a default.
 */
export function resolveModelProbeUserAgent(config: ModelProbeConfig, siteOverride?: string | null): string {
  const override = typeof siteOverride === 'string' ? siteOverride.trim() : '';
  if (override) return override;

  const preset = config.userAgents.find((entry) => entry.id === config.defaultUserAgentId);
  return preset?.value.trim() || '';
}
