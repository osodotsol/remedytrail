/**
 * Corrective-action classification configuration (M1.3).
 *
 * A clean, validated configuration model for the set of work types that count as corrective
 * actions. It is deliberately storage-free: no scope, no Forge storage, no admin UI.
 *
 *   DEFAULT      no configuration was supplied -> the documented RemedyTrail defaults are active
 *   CONFIGURED   a valid configured set was supplied -> that set is active
 *   FALLBACK     configuration was supplied but invalid, or a configuration provider failed ->
 *                the documented defaults are active and the reason is reported
 *
 * Matching uses `canonicalWorkType` (trim, strip a leading Jira "[System]" marker, collapse
 * whitespace, lowercase) on both sides, so display formatting differences do not change the
 * result. No Jira issue type id is ever hard-coded; work types are matched by name, the same
 * identifier a Jira administrator sees on the work type. Subtasks are never classified
 * automatically: a subtask counts only when its work type is in the active list.
 *
 * Persistence boundary (see docs/CONFIGURATION.md): saving administrator configuration requires
 * the `storage:app` scope (Forge KVS, billable above the free tier) or a Jira write scope, plus
 * a `jira:adminPage` module. None of those are added here. `loadClassifierConfig(provider)` is the
 * single seam a future, separately-approved storage-backed provider plugs into; the default
 * provider is absent, so the resolver uses the documented defaults.
 */
import { DEFAULT_CLASSIFIER_CONFIG } from './classify.js';
import { canonicalWorkType } from './discovery.js';

export const CLASSIFIER_CONFIG_STATE = Object.freeze({
  DEFAULT: 'DEFAULT',
  CONFIGURED: 'CONFIGURED',
  FALLBACK: 'FALLBACK',
});

export const CLASSIFIER_FALLBACK = Object.freeze({
  INVALID_CONFIG: 'INVALID_CONFIG',
  CONFIGURATION_UNAVAILABLE: 'CONFIGURATION_UNAVAILABLE',
});

/** Upper bounds on a supplied configuration, so a bad payload stays small and bounded. */
export const MAX_ACTION_ISSUE_TYPES = 50;
export const MAX_ISSUE_TYPE_NAME = 120;

/** @typedef {{ state: 'DEFAULT'|'CONFIGURED'|'FALLBACK', actionIssueTypes: string[], defaults: string[], fallbackReason: string|null, warnings: string[] }} ClassifierResolution */
/** @typedef {{ kind: string }} ClassifierConfigError */

const cleanName = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();

/**
 * Validate a supplied configuration object and resolve the active corrective-action work types.
 * Never throws. Anything unexpected falls back to the documented defaults.
 * @param {unknown} raw configuration as supplied (unknown shape), or null/undefined for none
 * @param {{ error?: ClassifierConfigError|null }} [options] `error` when a configuration provider failed
 * @returns {ClassifierResolution}
 */
export function resolveClassifierConfig(raw, options = {}) {
  const defaults = [...DEFAULT_CLASSIFIER_CONFIG.actionIssueTypes];
  const fallback = (/** @type {string} */ reason, /** @type {string[]} */ warnings = []) => ({
    state: /** @type {const} */ ('FALLBACK'),
    actionIssueTypes: [...defaults],
    defaults: [...defaults],
    fallbackReason: reason,
    warnings,
  });

  if (options.error) return fallback(CLASSIFIER_FALLBACK.CONFIGURATION_UNAVAILABLE);
  if (raw == null) {
    return { state: CLASSIFIER_CONFIG_STATE.DEFAULT, actionIssueTypes: [...defaults], defaults: [...defaults], fallbackReason: null, warnings: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(/** @type {any} */ (raw).actionIssueTypes)) {
    return fallback(CLASSIFIER_FALLBACK.INVALID_CONFIG);
  }

  /** @type {string[]} */
  const active = [];
  const seen = new Set();
  let dropped = 0;
  let truncated = 0;
  for (const entry of /** @type {any[]} */ (/** @type {any} */ (raw).actionIssueTypes)) {
    if (typeof entry !== 'string') { dropped += 1; continue; }
    const name = cleanName(entry);
    if (!name || name.length > MAX_ISSUE_TYPE_NAME || !canonicalWorkType(name)) { dropped += 1; continue; }
    const key = canonicalWorkType(name);
    if (seen.has(key)) continue; // duplicates collapse; the first spelling is kept for display
    if (active.length >= MAX_ACTION_ISSUE_TYPES) { truncated += 1; continue; }
    seen.add(key);
    active.push(name);
  }

  /** @type {string[]} */
  const warnings = [];
  if (dropped > 0) warnings.push(`${dropped} configured work-type entr${dropped === 1 ? 'y was' : 'ies were'} ignored because ${dropped === 1 ? 'it is' : 'they are'} not a valid work-type name.`);
  if (truncated > 0) warnings.push(`${truncated} configured work-type entr${truncated === 1 ? 'y was' : 'ies were'} ignored because the limit of ${MAX_ACTION_ISSUE_TYPES} work types was reached.`);
  if (active.length === 0) return fallback(CLASSIFIER_FALLBACK.INVALID_CONFIG, warnings);

  return { state: CLASSIFIER_CONFIG_STATE.CONFIGURED, actionIssueTypes: active, defaults: [...defaults], fallbackReason: null, warnings };
}

/**
 * Load a configuration from an optional provider (the seam for a future, separately-approved
 * storage-backed configuration source). With no provider, no configuration is supplied and the
 * defaults are active. A provider failure is reported as CONFIGURATION_UNAVAILABLE; its message
 * is never surfaced or logged here, so provider details cannot leak to the panel.
 * @param {(() => unknown | Promise<unknown>)|null|undefined} provider
 * @returns {Promise<{ raw: unknown, error: ClassifierConfigError|null }>}
 */
export async function loadClassifierConfig(provider) {
  if (typeof provider !== 'function') return { raw: null, error: null };
  try {
    return { raw: await provider(), error: null };
  } catch {
    return { raw: null, error: { kind: CLASSIFIER_FALLBACK.CONFIGURATION_UNAVAILABLE } };
  }
}
