/**
 * Post-Incident Review (PIR) completeness: an evidence-based checklist of the four review fields
 * Jira shows on a PIR (live: SECOPS-157):
 *
 *   1. Investigation reason   2. Root cause   3. Workaround   4. Primary incident
 *
 * Read-only. Field ids and types are never hard-coded: they are located by name in the site's
 * GET /rest/api/3/field response (the same list discovery uses for "Primary incident"), and the
 * field value is read from the opened work item in one GET issue. Both are shared with discovery
 * by trail.js, so a PIR panel load still makes one GET /field and one field-value GET issue.
 *
 * States are kept distinct so "unavailable" is never shown as "missing":
 *   DOCUMENTED      the field was returned and has a value
 *   EMPTY           the field was returned and is explicitly empty (null / '' / [] / {})
 *   NOT_CONFIGURED  no field with the configured name exists in the site's field list
 *   INACCESSIBLE    the field exists, but Jira did not return it for this work item (it may not
 *                   be visible to the current user)
 *   UNAVAILABLE     the field list or the field value request failed
 *   UNREADABLE      (Primary incident only) a value was returned in an unrecognised shape
 *
 * The review-health state is derived from documentation only and is independent of the Jira
 * workflow status (recorded separately as `workflowOpen`). Documentation completeness never shows
 * that the incident cause was remediated.
 *
 * Field names in DEFAULT_COMPLETENESS_CONFIG are RemedyTrail conventions for the names Jira shows
 * on the PIR screen, not Atlassian-defined standard fields, and are not yet admin-configurable.
 */
import { isDone } from './classify.js';
import { canonicalWorkType, findPrimaryIncidentFieldIds } from './discovery.js';

/** Max characters of a field value shown in the panel; longer values are truncated with an ellipsis. */
export const MAX_VALUE_CHARS = 280;
const CUSTOM_FIELD_ID = /^customfield_\d+$/;

/**
 * @typedef {{ key: string, label: string, name: string }} CompletenessFieldDef
 * @typedef {{ fields: readonly CompletenessFieldDef[] }} CompletenessConfig
 */

/** @type {CompletenessConfig} */
export const DEFAULT_COMPLETENESS_CONFIG = Object.freeze({
  fields: Object.freeze([
    Object.freeze({ key: 'investigationReason', label: 'Investigation reason', name: 'Investigation reason' }),
    Object.freeze({ key: 'rootCause', label: 'Root cause', name: 'Root cause' }),
    Object.freeze({ key: 'workaround', label: 'Workaround', name: 'Workaround' }),
  ]),
});

/** Primary incident is always the fourth field; its name comes from the discovery config. */
const PRIMARY_INCIDENT_DEF = Object.freeze({ key: 'primaryIncident', label: 'Primary incident' });

/**
 * Custom fields whose name matches a configured completeness field name (case/whitespace and a
 * leading Jira "[System]" marker ignored). Returns located field metadata including Jira's
 * schema type, in configured order. Standard fields are not considered: these are custom fields.
 * @param {{ id: string, name: string, schemaType?: string|null }[]} fields
 * @param {CompletenessConfig} config
 * @returns {{ key: string, label: string, id: string, name: string, type: string|null }[]}
 */
export function findCompletenessFieldIds(fields, config = DEFAULT_COMPLETENESS_CONFIG) {
  const out = [];
  for (const def of config.fields) {
    const wanted = canonicalWorkType(def.name);
    const match = fields.find((f) => CUSTOM_FIELD_ID.test(f.id) && canonicalWorkType(f.name) === wanted);
    if (match) out.push({ key: def.key, label: def.label, id: match.id, name: match.name, type: match.schemaType ?? null });
  }
  return out;
}

/**
 * Plain text of an Atlassian Document Format node (REST v3 rich-text custom fields).
 * @param {any} node
 * @returns {string}
 */
function adfText(node) {
  if (!node || typeof node !== 'object') return '';
  const parts = [];
  if (typeof node.text === 'string') parts.push(node.text);
  for (const child of Array.isArray(node.content) ? node.content : []) {
    const t = adfText(child);
    if (t) parts.push(t);
  }
  return parts.join(' ').trim();
}

/**
 * Reduce a raw Jira field value to plain display text. Handles strings, numbers/booleans, arrays,
 * ADF documents, and objects carrying `value` or `name` (select-like fields). Unknown structured
 * values are reported as recorded without dumping the raw object.
 * @param {unknown} value
 * @returns {string|null}
 */
function plainText(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const parts = value.map(plainText).filter((t) => typeof t === 'string' && t.trim() !== '');
    return parts.length > 0 ? parts.join(', ') : null;
  }
  if (typeof value === 'object') {
    const o = /** @type {any} */ (value);
    if (o.type === 'doc' || Array.isArray(o.content)) return adfText(o);
    if (typeof o.value === 'string' || typeof o.value === 'number') return String(o.value);
    if (typeof o.name === 'string') return o.name;
    return 'Structured value recorded';
  }
  return null;
}

/**
 * Describe a raw field value for display. `empty` is true only when Jira returned an explicitly
 * empty value (null, '', whitespace, [] or {}); it is never used for a value that was not returned.
 * @param {unknown} value
 * @returns {{ empty: boolean, text: string|null, truncated: boolean }}
 */
export function describeFieldValue(value) {
  if (value == null) return { empty: true, text: null, truncated: false };
  if (Array.isArray(value) && value.length === 0) return { empty: true, text: null, truncated: false };
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return { empty: true, text: null, truncated: false };
  const raw = plainText(value);
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { empty: true, text: null, truncated: false };
  const truncated = text.length > MAX_VALUE_CHARS;
  return { empty: false, text: truncated ? `${text.slice(0, MAX_VALUE_CHARS - 1)}…` : text, truncated };
}

/**
 * Assess one configured (non-primary) field.
 * @param {CompletenessFieldDef} def
 * @param {{ key: string, label: string, id: string, type: string|null }|undefined} located
 * @param {{ list: any[]|null, errorKind: string|null }} fieldList
 * @param {{ values: Record<string, unknown>|null, errorKind: string|null }} fieldValues
 */
function assessField(def, located, fieldList, fieldValues) {
  const base = { key: def.key, label: def.label, fieldId: located?.id ?? null, fieldType: located?.type ?? null, value: null, truncated: false, candidates: [] };
  if (!fieldList.list) return { ...base, state: 'UNAVAILABLE' };
  if (!located) return { ...base, state: 'NOT_CONFIGURED' };
  if (!fieldValues.values) return { ...base, state: 'UNAVAILABLE' };
  if (!Object.prototype.hasOwnProperty.call(fieldValues.values, located.id)) return { ...base, state: 'INACCESSIBLE' };
  const described = describeFieldValue(fieldValues.values[located.id]);
  if (described.empty) return { ...base, state: 'EMPTY' };
  return { ...base, state: 'DOCUMENTED', value: described.text, truncated: described.truncated };
}

/**
 * Assess the Primary incident field from discovery's own reading of it (the same GET issue value).
 * A linked incident found by discovery is recorded only as a candidate, never as an authoritative
 * Primary incident selection.
 * @param {any} discovery result of discoverViaIncidents
 * @param {{ list: any[]|null, errorKind: string|null }} fieldList
 * @param {{ primaryIncidentFieldNames: readonly string[] }} discoveryConfig
 */
function assessPrimaryIncident(discovery, fieldList, discoveryConfig) {
  const ids = fieldList.list ? findPrimaryIncidentFieldIds(fieldList.list, discoveryConfig.primaryIncidentFieldNames) : [];
  const meta = ids.length > 0 && fieldList.list ? fieldList.list.find((f) => f.id === ids[0]) : null;
  const base = {
    key: PRIMARY_INCIDENT_DEF.key, label: PRIMARY_INCIDENT_DEF.label,
    fieldId: meta?.id ?? null, fieldType: meta?.schemaType ?? null,
    value: null, truncated: false, candidates: [],
  };
  const candidates = discovery.basis === 'LINKED_CANDIDATE'
    ? discovery.incidents.map((/** @type {any} */ i) => ({ key: i.key ?? null, label: i.relation?.label ?? null }))
    : [];
  const state = discovery.primaryField?.state;
  switch (state) {
    case 'PRESENT': {
      const refs = discovery.primaryField.refs ?? [];
      const value = refs.map((/** @type {{ key: string|null, id: string|null }} */ r) => r.key ?? (r.id ? `#${r.id}` : null)).filter(Boolean).join(', ') || null;
      return { ...base, state: 'DOCUMENTED', value };
    }
    case 'EMPTY':
      return { ...base, state: 'EMPTY', candidates };
    case 'INACCESSIBLE':
      return { ...base, state: 'INACCESSIBLE', candidates };
    case 'NOT_FOUND':
      return { ...base, state: 'NOT_CONFIGURED' };
    case 'UNREADABLE':
      return { ...base, state: 'UNREADABLE', candidates };
    case 'UNAVAILABLE':
    default:
      return { ...base, state: 'UNAVAILABLE' };
  }
}

/**
 * Build the completeness view model for the opened work item.
 * @param {{
 *   root: import('./relations.js').WorkItem,
 *   discovery: any,
 *   fieldList: { list: any[]|null, errorKind: string|null },
 *   fieldValues: { values: Record<string, unknown>|null, errorKind: string|null },
 *   config?: CompletenessConfig,
 *   discoveryConfig: { primaryIncidentFieldNames: readonly string[] },
 * }} input
 */
export function assessCompleteness({ root, discovery, fieldList, fieldValues, config = DEFAULT_COMPLETENESS_CONFIG, discoveryConfig }) {
  if (!discovery?.applies) {
    return { applies: false, health: null, workflowOpen: !isDone(root), fields: [], missing: [], unverified: [], candidateIncidents: [] };
  }
  const located = findCompletenessFieldIds(fieldList.list ?? [], config);
  const byKey = new Map(located.map((l) => [l.key, l]));
  const fields = [
    ...config.fields.map((def) => assessField(def, byKey.get(def.key), fieldList, fieldValues)),
    assessPrimaryIncident(discovery, fieldList, discoveryConfig),
  ];
  const missing = fields.filter((f) => f.state === 'EMPTY').map((f) => f.key);
  const unverified = fields.filter((f) => ['NOT_CONFIGURED', 'INACCESSIBLE', 'UNAVAILABLE', 'UNREADABLE'].includes(f.state)).map((f) => f.key);
  // Documentation-only health: independent of the Jira workflow status (recorded as workflowOpen).
  const health = missing.length > 0 ? 'NEEDS_ATTENTION' : unverified.length > 0 ? 'UNVERIFIED' : 'COMPLETE';
  const candidateIncidents = fields.find((f) => f.key === PRIMARY_INCIDENT_DEF.key)?.candidates ?? [];
  return { applies: true, health, workflowOpen: !isDone(root), fields, missing, unverified, candidateIncidents };
}
