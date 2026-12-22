/**
 * Bounded one-hop relationship discovery for post-incident reviews (PIRs).
 *
 * When the opened issue is a PIR, its corrective actions usually hang off the *incident*, not the
 * PIR (live: SECOPS-157 links only to SECOPS-151, whose five subtasks are not on SECOPS-157).
 * This module finds the incident and adds exactly one more hop from it:
 *
 *  1. Primary incident field (authoritative when readable): located by name via GET /field, read
 *     with one GET issue. States: PRESENT | EMPTY | NOT_FOUND | UNREADABLE | UNAVAILABLE.
 *  2. Otherwise, candidate incidents: direct links whose target has an incident work type AND
 *     whose actual Jira link type + direction match `incidentLinkRules`. These are candidates,
 *     never presented as the authoritative primary incident.
 *  3. For each chosen incident (at most MAX_INCIDENTS_TO_TRAVERSE): one GET issue, then its
 *     subtasks and the links matching `hopLinkRules`. Nothing found is traversed further.
 *
 * Bounds per panel load on a PIR: 1 GET /field + 1 GET issue (field value) + up to 3 GET issue
 * (incidents). Non-PIR issues make none of these calls. Failures are isolated per step and
 * reported as UNAVAILABLE, never as an empty result. All calls are reads made as the user.
 *
 * Defaults are RemedyTrail conventions, not Atlassian-defined, and are not yet admin-configurable.
 */
import { JiraError, ISSUE_FIELDS } from './jira.js';
import { addDirect, addDiscovered, matchesRule, toWorkItem, validKey } from './relations.js';

/**
 * @typedef {{ linkType: string, direction: 'INWARD'|'OUTWARD'|'ANY', source?: string }} LinkRule
 * @typedef {{
 *   pirIssueTypes: readonly string[],
 *   incidentIssueTypes: readonly string[],
 *   incidentLinkRules: readonly LinkRule[],
 *   hopLinkRules: readonly LinkRule[],
 *   primaryIncidentFieldNames: readonly string[],
 * }} DiscoveryConfig
 */

/**
 * Link rules match the Jira link type *name* plus the direction as seen from the issue that owns
 * the link (INWARD = the issue shows the type's inward phrase, e.g. "is caused by"). Link type ids
 * (e.g. 10006) differ per site and are deliberately not used. Each rule records its provenance.
 * @param {string} linkType @param {'INWARD'|'OUTWARD'|'ANY'} direction @param {string} source
 * @returns {LinkRule}
 */
const rule = (linkType, direction, source) => Object.freeze({ linkType, direction, source });

/** @type {DiscoveryConfig} */
export const DEFAULT_DISCOVERY_CONFIG = Object.freeze({
  pirIssueTypes: Object.freeze(['Post-incident review', 'Post incident review', 'PIR']),
  // "Security Incident": verified live (SECOPS-151). "Incident": JSM ITSM default, kept for other sites.
  incidentIssueTypes: Object.freeze(['Incident', 'Security Incident']),
  // Which PIR -> incident links make the incident a candidate.
  incidentLinkRules: Object.freeze([
    // Verified live: SECOPS-157 "is caused by" SECOPS-151 (type "Problem/Incident", inward: "is caused by",
    // outward: "causes"). The reverse ("PIR causes incident") is not accepted.
    rule('Problem/Incident', 'INWARD', 'verified on the development site (SECOPS-157 -> SECOPS-151)'),
    // RemedyTrail convention (not live-verified): a PIR that "relates to" an incident. Symmetric type.
    rule('Relates', 'ANY', 'RemedyTrail convention, not live-verified'),
  ]),
  // Which incident -> X links (besides subtasks, which are always followed) are followed for the one extra hop.
  hopLinkRules: Object.freeze([rule('Relates', 'ANY', 'RemedyTrail convention, not live-verified')]),
  primaryIncidentFieldNames: Object.freeze(['Primary incident']),
});

export const MAX_INCIDENTS_TO_TRAVERSE = 3;
export const MAX_DISCOVERED_PER_INCIDENT = 50;
/** Total related records (direct + discovered) cap; matches the search's id-list cap. */
export const MAX_RELATED_RECORDS = 100;
const MAX_FIELD_IDS = 3;
const CUSTOM_FIELD_ID = /^customfield_\d+$/;

const norm = (/** @type {unknown} */ s) => String(s ?? '').trim().toLowerCase();
/** @param {string|null|undefined} name @param {readonly string[]} list */
const inList = (name, list) => Boolean(name) && list.some((t) => norm(t) === norm(name));

/**
 * Canonical form of a Jira work-type name, for MATCHING ONLY — never for display. The original
 * name is kept on the work item and shown as Jira reports it.
 *
 * Jira's UI shows system work types with a "[System]" prefix (live: SECOPS-157 is
 * "[System] Post-incident review"). Trims, strips a leading "[System]" marker, collapses internal
 * whitespace and lowercases. Anything that is not a string (missing/malformed) is ''.
 * @param {unknown} name
 */
export function canonicalWorkType(name) {
  if (typeof name !== 'string') return '';
  return name.trim().replace(/^\[\s*system\s*\]/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * PIR matching compares canonical forms, so the Jira "[System]" marker, case and surrounding
 * whitespace do not matter. The configured PIR names are canonicalised the same way.
 * @param {unknown} name @param {readonly string[]} list
 */
const inCanonicalList = (name, list) => {
  const canonical = canonicalWorkType(name);
  return Boolean(canonical) && list.some((t) => canonicalWorkType(t) === canonical);
};

/** @param {{ issueType?: { name?: string|null } | null } | null | undefined} item @param {DiscoveryConfig} config */
export const isPir =(item, config = DEFAULT_DISCOVERY_CONFIG) => inCanonicalList(item?.issueType?.name, config.pirIssueTypes);
/** @param {{ issueType: { name: string|null } }} item @param {DiscoveryConfig} config */
export const isIncident = (item, config = DEFAULT_DISCOVERY_CONFIG) => inList(item.issueType.name, config.incidentIssueTypes);

/**
 * Custom field ids whose name matches a configured Primary incident field name.
 * @param {{ id: string, name: string }[]} fields
 * @param {readonly string[]} names
 */
export function findPrimaryIncidentFieldIds(fields, names) {
  return fields.filter((f) => CUSTOM_FIELD_ID.test(f.id) && inList(f.name, names)).map((f) => f.id).slice(0, MAX_FIELD_IDS);
}

/**
 * Interpret a Primary incident field value. Its format is not documented by Atlassian, so only
 * unambiguous shapes are accepted: issue objects ({ id } and/or { key }), issue keys, or lists of
 * them. Anything else is UNREADABLE (never treated as empty).
 * @param {unknown} value
 * @returns {{ state: 'EMPTY'|'PRESENT'|'UNREADABLE', refs: { id: string|null, key: string|null }[] }}
 */
export function parsePrimaryIncidentValue(value) {
  if (value == null || value === '' || (Array.isArray(value) && value.length === 0)) return { state: 'EMPTY', refs: [] };
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/).filter(Boolean) : [value];
  /** @type {{ id: string|null, key: string|null }[]} */
  const refs = [];
  for (const v of list) {
    if (typeof v === 'string') {
      const key = validKey(v);
      if (!key) return { state: 'UNREADABLE', refs: [] };
      refs.push({ id: null, key });
    } else if (v && typeof v === 'object') {
      const o = /** @type {any} */ (v);
      const id = o.id != null && /^\d+$/.test(String(o.id)) ? String(o.id) : null;
      const key = validKey(o.key);
      if (!id && !key) return { state: 'UNREADABLE', refs: [] };
      refs.push({ id, key });
    } else {
      return { state: 'UNREADABLE', refs: [] };
    }
  }
  return { state: 'PRESENT', refs };
}

/**
 * Direct links to incident-type work items, split by whether the actual link type + direction
 * is a configured incident relationship.
 * @param {Map<string, import('./relations.js').RelatedEntry>} related
 * @param {DiscoveryConfig} config
 */
export function findIncidentCandidates(related, config = DEFAULT_DISCOVERY_CONFIG) {
  /** @type {{ entry: import('./relations.js').RelatedEntry, relation: import('./relations.js').Relation }[]} */
  const eligible = [];
  /** @type {{ entry: import('./relations.js').RelatedEntry, labels: string[] }[]} */
  const ineligible = [];
  for (const entry of related.values()) {
    if (!isIncident(entry.item, config)) continue;
    const links = entry.relations.filter((r) => r.kind === 'LINK');
    if (links.length === 0) continue;
    const match = links.find((r) => matchesRule(r, config.incidentLinkRules));
    if (match) eligible.push({ entry, relation: match });
    else ineligible.push({ entry, labels: links.map((r) => r.label) });
  }
  return { eligible, ineligible };
}

/** @param {unknown} err */
const jiraKind = (err) => (err instanceof JiraError ? err.kind : null);

/**
 * Load field metadata (GET /rest/api/3/field) once per panel load. Jira errors are returned as
 * `errorKind` (never as an empty list), so a failed lookup is not mistaken for "not configured".
 * @param {ReturnType<typeof import('./jira.js').createJiraClient>} jira
 * @returns {Promise<{ list: { id: string, name: string, custom: boolean, schemaType: string|null }[]|null, errorKind: string|null }>}
 */
export async function loadFieldList(jira) {
  try {
    return { list: await jira.getFields(), errorKind: null };
  } catch (err) {
    if (!(err instanceof JiraError)) throw err;
    return { list: null, errorKind: jiraKind(err) };
  }
}

/**
 * Read the given field ids from the opened issue in one GET issue. A Jira error is returned as
 * `errorKind` with `values: null` (retrieval failed, not empty). With no ids no request is made.
 * @param {ReturnType<typeof import('./jira.js').createJiraClient>} jira
 * @param {string} rootId
 * @param {readonly string[]} ids
 * @param {string} [operation]
 * @returns {Promise<{ values: Record<string, unknown>|null, errorKind: string|null }>}
 */
export async function loadFieldValues(jira, rootId, ids, operation = 'jira.getPirFields') {
  if (ids.length === 0) return { values: {}, errorKind: null };
  try {
    const issue = await jira.getIssue(rootId, ids, operation);
    return { values: issue?.fields && typeof issue.fields === 'object' ? issue.fields : {}, errorKind: null };
  } catch (err) {
    if (!(err instanceof JiraError)) throw err;
    return { values: null, errorKind: jiraKind(err) };
  }
}

/**
 * Run discovery for the opened issue, mutating `related` with discovered records.
 * `fieldList` / `fieldValues` may be supplied by the caller (trail.js loads them once per panel
 * load and shares them with completeness); when omitted they are fetched here.
 * @param {ReturnType<typeof import('./jira.js').createJiraClient>} jira
 * @param {{ issue: any, root: import('./relations.js').WorkItem, related: Map<string, import('./relations.js').RelatedEntry>, config?: DiscoveryConfig, fieldList?: { list: any[]|null, errorKind: string|null }, fieldValues?: { values: Record<string, unknown>|null, errorKind: string|null } }} input
 */
export async function discoverViaIncidents(jira, { issue, root, related, config = DEFAULT_DISCOVERY_CONFIG, fieldList, fieldValues }) {
  const rootKey = validKey(issue?.key);
  const { eligible, ineligible } = findIncidentCandidates(related, config);
  const rules = {
    pirIssueTypes: [...config.pirIssueTypes],
    incidentIssueTypes: [...config.incidentIssueTypes],
    incidentLinkTypes: config.incidentLinkRules.map(ruleText),
    hopLinkTypes: config.hopLinkRules.map(ruleText),
  };
  if (!isPir(root, config)) {
    return {
      applies: false,
      primaryField: { state: /** @type {const} */ ('NOT_CHECKED'), errorKind: null, refs: [] },
      basis: null,
      incidents: [],
      ineligibleIncidentLinks: [],
      linkedIncidentCount: eligible.length + ineligible.length,
      partial: false,
      warnings: [],
      rules,
    };
  }

  /** @type {string[]} */
  const warnings = [];
  const primaryField = await readPrimaryIncidentField(jira, root, config, { fieldList, fieldValues });
  if (primaryField.state === 'UNAVAILABLE') warnings.push('The Primary incident field could not be read from Jira.');

  /** @type {{ id: string|null, key: string|null, basis: 'PRIMARY_INCIDENT_FIELD'|'LINKED_CANDIDATE', relation: import('./relations.js').Relation }[]} */
  let targets;
  /** @type {'PRIMARY_INCIDENT_FIELD'|'LINKED_CANDIDATE'|null} */
  let basis = null;
  if (primaryField.state === 'PRESENT') {
    basis = 'PRIMARY_INCIDENT_FIELD';
    targets = primaryField.refs.map((ref) => {
      const entry = [...related.values()].find((e) => (ref.id && e.item.id === ref.id) || (ref.key && e.item.key === ref.key));
      const link = entry?.relations.find((r) => r.kind === 'LINK');
      return { id: entry?.item.id ?? ref.id, key: entry?.item.key ?? ref.key, basis: /** @type {const} */ ('PRIMARY_INCIDENT_FIELD'), relation: link ?? FIELD_RELATION };
    });
  } else {
    basis = eligible.length > 0 ? 'LINKED_CANDIDATE' : null;
    targets = eligible.map(({ entry, relation }) => ({ id: entry.item.id, key: entry.item.key, basis: /** @type {const} */ ('LINKED_CANDIDATE'), relation }));
  }
  // De-duplicate targets, never traverse the opened issue itself.
  targets = targets.filter((t, i) => t.id !== root.id && t.key !== rootKey && targets.findIndex((u) => (t.id && u.id === t.id) || (t.key && u.key === t.key)) === i);

  const incidents = [];
  let rateLimited = false;
  for (const [index, target] of targets.entries()) {
    const base = { id: target.id, key: target.key, summary: /** @type {string|null} */ (null), basis: target.basis, relation: target.relation };
    if (index >= MAX_INCIDENTS_TO_TRAVERSE) {
      incidents.push({ ...base, state: 'NOT_EXPLORED_LIMIT', errorKind: null, requestId: null, stats: null });
      continue;
    }
    if (rateLimited) {
      incidents.push({ ...base, state: 'UNAVAILABLE', errorKind: 'RATE_LIMITED', requestId: null, stats: null });
      continue;
    }
    try {
      const incidentIssue = await jira.getIssue(/** @type {string} */ (target.id ?? target.key), ISSUE_FIELDS, 'jira.getLinkedIncident');
      const incidentItem = toWorkItem(incidentIssue, true);
      if (!incidentItem || incidentItem.id === root.id) {
        incidents.push({ ...base, state: 'UNAVAILABLE', errorKind: 'NO_DATA', requestId: null, stats: null });
        continue;
      }
      const viaStep = { fromId: root.id, fromKey: rootKey, relation: target.relation };
      // A field-only primary incident (no direct link) is itself a direct record via the field.
      if (!related.has(incidentItem.id)) addDirect(related, incidentItem, target.relation, viaStep);
      const stats = addDiscovered(related, {
        incidentIssue, viaStep, rootId: root.id, rules: config.hopLinkRules,
        maxPerIncident: MAX_DISCOVERED_PER_INCIDENT, maxTotal: MAX_RELATED_RECORDS,
      });
      incidents.push({ ...base, id: incidentItem.id, key: incidentItem.key, summary: incidentItem.summary, state: 'EXPLORED', errorKind: null, requestId: null, stats });
    } catch (err) {
      if (!(err instanceof JiraError)) throw err;
      if (err.kind === 'RATE_LIMITED') rateLimited = true;
      incidents.push({ ...base, state: 'UNAVAILABLE', errorKind: err.kind, requestId: err.requestId ?? null, stats: null });
    }
  }

  const label = (/** @type {{ key: string|null }} */ i) => i.key ?? 'a linked incident';
  for (const i of incidents) {
    if (i.state === 'UNAVAILABLE') warnings.push(`Related work of ${label(i)} could not be loaded${i.errorKind === 'NOT_FOUND' || i.errorKind === 'NOT_PERMITTED' ? ': it may not exist or you may not have permission to view it' : i.errorKind === 'RATE_LIMITED' ? ': Jira is rate limiting requests' : ''}.`);
  }
  const notExplored = incidents.filter((i) => i.state === 'NOT_EXPLORED_LIMIT').length;
  if (notExplored > 0) warnings.push(`Only the first ${MAX_INCIDENTS_TO_TRAVERSE} linked incidents were explored; ${notExplored} more were not.`);
  const limited = incidents.reduce((n, i) => n + (i.stats?.limited ?? 0), 0);
  if (limited > 0) warnings.push(`${limited} work item(s) related to linked incidents were not included because the record limit was reached.`);

  return {
    applies: true,
    // `refs` lets completeness show the authoritative Primary incident value without re-reading it.
    primaryField: { state: primaryField.state, errorKind: primaryField.errorKind, refs: primaryField.refs },
    basis,
    incidents,
    ineligibleIncidentLinks: primaryField.state === 'PRESENT' ? [] : ineligible.map(({ entry, labels }) => ({ id: entry.item.id, key: entry.item.key, labels })),
    linkedIncidentCount: eligible.length + ineligible.length,
    partial: primaryField.state === 'UNAVAILABLE' || notExplored > 0 || limited > 0 || incidents.some((i) => i.state === 'UNAVAILABLE'),
    warnings,
    rules,
  };
}

/** @type {import('./relations.js').Relation} */
const FIELD_RELATION = Object.freeze({ kind: 'FIELD', label: 'Primary incident', linkType: null, direction: null });

/** @param {LinkRule} r */
const ruleText = (r) => `${r.linkType}${r.direction === 'ANY' ? '' : ` (${r.direction.toLowerCase()})`}`;

/**
 * Read the Primary incident field value. States are kept distinct:
 *  PRESENT     — a value was returned and interpreted;
 *  EMPTY       — the field was returned and is explicitly empty (null / '');
 *  INACCESSIBLE — the field was located, but Jira did not return it for this work item (it may
 *                not be visible to the current user). Never treated as empty;
 *  UNREADABLE  — a value was returned in a shape RemedyTrail cannot interpret;
 *  NOT_FOUND   — no field with a configured name exists in the site's field list;
 *  UNAVAILABLE — the field list or the value request failed.
 * @param {ReturnType<typeof import('./jira.js').createJiraClient>} jira
 * @param {import('./relations.js').WorkItem} root
 * @param {DiscoveryConfig} config
 * @param {{ fieldList?: { list: any[]|null, errorKind: string|null }, fieldValues?: { values: Record<string, unknown>|null, errorKind: string|null } }} [preloaded]
 * @returns {Promise<{ state: 'PRESENT'|'EMPTY'|'INACCESSIBLE'|'NOT_FOUND'|'UNREADABLE'|'UNAVAILABLE', errorKind: string|null, refs: { id: string|null, key: string|null }[] }>}
 */
async function readPrimaryIncidentField(jira, root, config, preloaded = {}) {
  const fieldList = preloaded.fieldList ?? await loadFieldList(jira);
  if (!fieldList.list) return { state: 'UNAVAILABLE', errorKind: fieldList.errorKind ?? 'NO_DATA', refs: [] };
  const ids = findPrimaryIncidentFieldIds(fieldList.list, config.primaryIncidentFieldNames);
  if (ids.length === 0) return { state: 'NOT_FOUND', errorKind: null, refs: [] };
  const fieldValues = preloaded.fieldValues ?? await loadFieldValues(jira, root.id, ids, 'jira.getPrimaryIncidentField');
  if (!fieldValues.values) return { state: 'UNAVAILABLE', errorKind: fieldValues.errorKind ?? 'NO_DATA', refs: [] };
  // A requested field id that is absent from the response was not returned for this work item.
  const values = fieldValues.values;
  const returned = ids.filter((id) => Object.prototype.hasOwnProperty.call(values, id));
  if (returned.length === 0) return { state: 'INACCESSIBLE', errorKind: null, refs: [] };
  const parsed = returned.map((id) => parsePrimaryIncidentValue(values[id]));
  const present = parsed.filter((p) => p.state === 'PRESENT');
  if (present.length > 0) return { state: 'PRESENT', errorKind: null, refs: present.flatMap((p) => p.refs) };
  if (parsed.some((p) => p.state === 'UNREADABLE')) return { state: 'UNREADABLE', errorKind: null, refs: [] };
  return { state: 'EMPTY', errorKind: null, refs: [] };
}
