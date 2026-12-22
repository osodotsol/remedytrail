/**
 * Turn Jira REST issue data into RemedyTrail work items, relationships and provenance paths.
 *
 * Relationship sources (all from Jira, so they respect the viewer's permissions):
 *  - fields.issuelinks: each link carries its real type and direction. On issue A,
 *      { outwardIssue: X, type.outward: "blocks" }   means  "A blocks X"
 *      { inwardIssue:  Y, type.inward:  "is blocked by" } means "A is blocked by Y"
 *    The label is the phrase from A's point of view, so direction is never lost.
 *  - fields.subtasks: subtasks of A.
 *  - JQL `parent = A`: child work items (e.g. issues under an epic), found by the search.
 *  - The PIR "Primary incident" field (relation kind FIELD), when readable.
 *
 * Every record keeps:
 *  - `relations`: its direct relationships to the opened issue (empty if it was only discovered
 *    through a linked incident);
 *  - `paths`: every route by which it was found. A path is 1 step (direct) or 2 steps
 *    (opened issue -> linked incident -> record). Each step names the issue it starts from and the
 *    relationship as seen from that issue.
 * Records are de-duplicated by Jira issue id; a record reached several ways keeps every path.
 */

/**
 * @typedef {{
 *   id: string, key: string|null, summary: string|null,
 *   issueType: { name: string|null, subtask: boolean },
 *   status: { name: string|null, statusCategory: { key: string|null, name: string|null } },
 *   assignee: { accountId: string|null, displayName: string|null } | null,
 *   dueAt: string|null, createdAt: string|null, resolvedAt: string|null,
 *   detailsLoaded: boolean,
 *   resolution: import('./evidence.js').ResolutionEvidence,
 *   attachments: import('./evidence.js').AttachmentEvidence,
 *   timeSpent: import('./evidence.js').TimeSpentEvidence,
 * }} WorkItem
 * @typedef {{ kind: 'LINK'|'SUBTASK'|'CHILD'|'FIELD', label: string, linkType: string|null, direction: 'INWARD'|'OUTWARD'|null }} Relation
 * @typedef {{ fromId: string, fromKey: string|null, relation: Relation }} Step
 * @typedef {Step[]} Path
 * @typedef {{ item: WorkItem, relations: Relation[], paths: Path[] }} RelatedEntry
 */

import { attachmentEvidence, resolutionEvidence, timeSpentEvidence } from './evidence.js';

const MAX_TEXT = 255;
export const KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

/** @param {unknown} v */
const text = (v) => (typeof v === 'string' && v.trim() ? v.slice(0, MAX_TEXT) : null);

/** @param {unknown} key */
export const validKey = (key) => (typeof key === 'string' && KEY_PATTERN.test(key) ? key : null);

/**
 * Normalise a Jira issue (from GET issue, search, or the abbreviated form embedded in a link
 * or subtask) into a WorkItem. Abbreviated forms lack assignee and dates; `detailsLoaded`
 * records whether full details were available.
 * @param {any} issue
 * @param {boolean} detailsLoaded
 * @returns {WorkItem|null}
 */
export function toWorkItem(issue, detailsLoaded) {
  const id = issue?.id != null ? String(issue.id) : null;
  if (!id || !/^\d+$/.test(id)) return null;
  const f = issue.fields ?? {};
  return {
    id,
    key: validKey(issue.key),
    summary: text(f.summary),
    issueType: { name: text(f.issuetype?.name), subtask: Boolean(f.issuetype?.subtask) },
    status: {
      name: text(f.status?.name),
      statusCategory: { key: text(f.status?.statusCategory?.key), name: text(f.status?.statusCategory?.name) },
    },
    assignee: f.assignee?.accountId
      ? { accountId: String(f.assignee.accountId), displayName: text(f.assignee.displayName) }
      : null,
    dueAt: typeof f.duedate === 'string' ? f.duedate : null,
    createdAt: typeof f.created === 'string' ? f.created : null,
    resolvedAt: typeof f.resolutiondate === 'string' ? f.resolutiondate : null,
    detailsLoaded,
    // Evidence coverage (M1.5): abbreviated forms report NOT_RETRIEVED, never "none".
    resolution: resolutionEvidence(f, detailsLoaded),
    attachments: attachmentEvidence(f, detailsLoaded),
    timeSpent: timeSpentEvidence(f, detailsLoaded),
  };
}

/**
 * The links and subtasks Jira reports on one issue, with each relationship from that issue's
 * point of view.
 * @param {any} issue
 * @returns {{ raw: any, relation: Relation }[]}
 */
export function issueRelations(issue) {
  const f = issue?.fields ?? {};
  /** @type {{ raw: any, relation: Relation }[]} */
  const out = [];
  for (const link of Array.isArray(f.issuelinks) ? f.issuelinks : []) {
    const type = link?.type ?? {};
    if (link?.outwardIssue) {
      out.push({ raw: link.outwardIssue, relation: { kind: 'LINK', label: text(type.outward) ?? text(type.name) ?? 'linked to', linkType: text(type.name), direction: 'OUTWARD' } });
    }
    if (link?.inwardIssue) {
      out.push({ raw: link.inwardIssue, relation: { kind: 'LINK', label: text(type.inward) ?? text(type.name) ?? 'linked to', linkType: text(type.name), direction: 'INWARD' } });
    }
  }
  for (const sub of Array.isArray(f.subtasks) ? f.subtasks : []) {
    out.push({ raw: sub, relation: SUBTASK });
  }
  return out;
}

/** @type {Relation} */
const SUBTASK = Object.freeze({ kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null });

/** @param {Relation} a @param {Relation} b */
const sameRelation = (a, b) => a.kind === b.kind && a.linkType === b.linkType && a.direction === b.direction;

/** @param {Path} p */
const pathSignature = (p) => p.map((s) => `${s.fromId}:${s.relation.kind}:${s.relation.linkType}:${s.relation.direction}`).join('>');

/**
 * Add a direct relationship (and its 1-step path) to an existing or new entry.
 * @param {Map<string, RelatedEntry>} related
 * @param {WorkItem} item
 * @param {Relation} relation
 * @param {Step} step
 */
export function addDirect(related, item, relation, step) {
  const entry = related.get(item.id);
  if (!entry) {
    related.set(item.id, { item, relations: [relation], paths: [[step]] });
    return;
  }
  if (!entry.relations.some((r) => sameRelation(r, relation))) entry.relations.push(relation);
  addPath(entry, [step]);
}

/** @param {RelatedEntry} entry @param {Path} path */
function addPath(entry, path) {
  const sig = pathSignature(path);
  if (!entry.paths.some((p) => pathSignature(p) === sig)) entry.paths.push(path);
}

/**
 * Collect the related items Jira reports directly on the opened issue (links and subtasks).
 * @param {any} issue the opened issue from GET /rest/api/3/issue
 * @returns {Map<string, RelatedEntry>}
 */
export function collectDirectRelations(issue) {
  /** @type {Map<string, RelatedEntry>} */
  const related = new Map();
  const selfId = String(issue?.id ?? '');
  const selfKey = validKey(issue?.key);
  for (const { raw, relation } of issueRelations(issue)) {
    const item = toWorkItem(raw, false);
    if (!item || item.id === selfId) continue; // self-links are ignored
    addDirect(related, item, relation, { fromId: selfId, fromKey: selfKey, relation });
  }
  return related;
}

/**
 * Exactly one additional hop: add the incident's subtasks and the links whose type and direction
 * match `rules`. The opened issue and the incident itself are never added (cycle / self-link
 * protection), records already present only gain a provenance path, and nothing found here is
 * traversed further.
 * @param {Map<string, RelatedEntry>} related
 * @param {{
 *   incidentIssue: any, viaStep: Step, rootId: string,
 *   rules: readonly { linkType: string, direction: 'INWARD'|'OUTWARD'|'ANY' }[],
 *   maxPerIncident: number, maxTotal: number,
 * }} input
 */
export function addDiscovered(related, { incidentIssue, viaStep, rootId, rules, maxPerIncident, maxTotal }) {
  const incidentId = String(incidentIssue?.id ?? '');
  const incidentKey = validKey(incidentIssue?.key);
  const stats = { added: 0, alreadyRelated: 0, skippedByRule: 0, skippedCycle: 0, limited: 0 };
  /** @type {Set<string>} */
  const seenHere = new Set();
  for (const { raw, relation } of issueRelations(incidentIssue)) {
    const item = toWorkItem(raw, false);
    if (!item) continue;
    if (item.id === rootId || item.id === incidentId) {
      stats.skippedCycle += 1;
      continue;
    }
    if (relation.kind !== 'SUBTASK' && !matchesRule(relation, rules)) {
      stats.skippedByRule += 1;
      continue;
    }
    /** @type {Path} */
    const path = [viaStep, { fromId: incidentId, fromKey: incidentKey, relation }];
    const entry = related.get(item.id);
    if (entry) {
      addPath(entry, path);
      if (!seenHere.has(item.id)) stats.alreadyRelated += 1;
      seenHere.add(item.id);
      continue;
    }
    if (stats.added >= maxPerIncident || related.size >= maxTotal) {
      stats.limited += 1;
      continue;
    }
    related.set(item.id, { item, relations: [], paths: [path] });
    seenHere.add(item.id);
    stats.added += 1;
  }
  return stats;
}

/**
 * Does a relationship match one of the configured { linkType, direction } rules?
 * Link type names compare case-insensitively; 'ANY' accepts both directions.
 * @param {Relation} relation
 * @param {readonly { linkType: string, direction: 'INWARD'|'OUTWARD'|'ANY' }[]} rules
 */
export function matchesRule(relation, rules) {
  if (relation.kind !== 'LINK' || !relation.linkType) return false;
  const type = relation.linkType.trim().toLowerCase();
  return rules.some((r) => String(r.linkType).trim().toLowerCase() === type && (r.direction === 'ANY' || r.direction === relation.direction));
}

/**
 * Merge the search results into the related map: replace abbreviated items with full details,
 * and add children of the opened issue that were not already known (as CHILD, or SUBTASK when
 * the work type is a subtask type).
 * @param {Map<string, RelatedEntry>} related
 * @param {any[]} searchIssues
 * @param {string} parentId
 * @param {string|null} [parentKey]
 */
export function mergeSearchResults(related, searchIssues, parentId, parentKey = null) {
  for (const raw of searchIssues) {
    const item = toWorkItem(raw, true);
    if (!item || item.id === parentId) continue;
    const isChild = String(raw?.fields?.parent?.id ?? '') === parentId;
    const entry = related.get(item.id);
    if (entry) {
      entry.item = item;
      if (isChild && !entry.relations.some((r) => r.kind === 'SUBTASK' || r.kind === 'CHILD')) {
        const relation = childRelation(item);
        addDirect(related, item, relation, { fromId: parentId, fromKey: parentKey, relation });
      }
    } else if (isChild) {
      const relation = childRelation(item);
      addDirect(related, item, relation, { fromId: parentId, fromKey: parentKey, relation });
    }
    // A search hit that is neither known nor a child cannot happen with our JQL; ignore defensively.
  }
}

/** @param {WorkItem} item @returns {Relation} */
function childRelation(item) {
  return item.issueType.subtask ? SUBTASK : { kind: 'CHILD', label: 'Child', linkType: null, direction: null };
}

/**
 * 'DIRECT' when any path is one step from the opened issue, otherwise 'LINKED_INCIDENT'.
 * @param {RelatedEntry} entry
 */
export function discoveryOf(entry) {
  return entry.paths.some((p) => p.length === 1) ? 'DIRECT' : 'LINKED_INCIDENT';
}
