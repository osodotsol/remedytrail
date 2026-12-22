/**
 * Evidence coverage contract (M1.5). See docs/EVIDENCE_MODEL.md.
 *
 * Each related work item reports separate evidence categories: workflow, attachments, time spent,
 * possible deliverables, development artifacts and verification. Every category states whether it
 * is available, confirmed absent, unavailable, not retrieved or limited, so a failed or restricted
 * lookup is never presented as "nothing exists". Verification is never established automatically.
 *
 * Pure functions only: no requests, no logging.
 */

export const EVIDENCE_STATE = Object.freeze({
  AVAILABLE: 'AVAILABLE',
  ABSENT: 'ABSENT',
  UNAVAILABLE: 'UNAVAILABLE',
  NOT_RETRIEVED: 'NOT_RETRIEVED',
  LIMITED: 'LIMITED',
  NOT_CHECKED: 'NOT_CHECKED',
});

/** Attachments listed per work item (the count still covers all of them). */
export const MAX_ATTACHMENTS_LISTED = 5;
const MAX_FILENAME = 80;
const NUMERIC_ID = /^\d+$/;

/**
 * @typedef {'AVAILABLE'|'ABSENT'|'UNAVAILABLE'|'NOT_RETRIEVED'} JiraEvidenceState
 * @typedef {{ state: JiraEvidenceState, count: number|null, items: { id: string, name: string|null, createdAt: string|null }[], hiddenCount: number }} AttachmentEvidence
 * @typedef {{ state: JiraEvidenceState, seconds: number|null }} TimeSpentEvidence
 * @typedef {{ state: JiraEvidenceState, name: string|null }} ResolutionEvidence
 */

const has = (/** @type {any} */ obj, /** @type {string} */ key) => obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);

/** @param {unknown} v @param {number} n */
const clip = (v, n) => (typeof v === 'string' && v.trim() ? (v.length > n ? `${v.slice(0, n - 1)}…` : v) : null);

/**
 * Attachment metadata from a Jira `attachment` field. Keeps only id, clipped filename and created
 * date; content, thumbnail and self URLs, author, MIME type and size are dropped.
 * @param {any} fields issue.fields
 * @param {boolean} detailsLoaded false for abbreviated link/subtask forms
 * @returns {AttachmentEvidence}
 */
export function attachmentEvidence(fields, detailsLoaded) {
  if (!detailsLoaded) return { state: 'NOT_RETRIEVED', count: null, items: [], hiddenCount: 0 };
  if (!has(fields, 'attachment') || !Array.isArray(fields.attachment)) return { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 };
  /** @type {{ id: string, name: string|null, createdAt: string|null }[]} */
  const all = [];
  const seen = new Set();
  for (const a of fields.attachment) {
    const id = a?.id != null ? String(a.id) : null;
    if (!id || !NUMERIC_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    all.push({ id, name: clip(a.filename, MAX_FILENAME), createdAt: typeof a.created === 'string' ? a.created : null });
  }
  return {
    state: all.length > 0 ? 'AVAILABLE' : 'ABSENT',
    count: all.length,
    items: all.slice(0, MAX_ATTACHMENTS_LISTED),
    hiddenCount: Math.max(0, all.length - MAX_ATTACHMENTS_LISTED),
  };
}

/**
 * Total logged time from the Jira `timespent` field (seconds). `null` is Jira's value when no work
 * is logged; a missing field means time tracking is disabled or hidden, which is not the same.
 * @param {any} fields
 * @param {boolean} detailsLoaded
 * @returns {TimeSpentEvidence}
 */
export function timeSpentEvidence(fields, detailsLoaded) {
  if (!detailsLoaded) return { state: 'NOT_RETRIEVED', seconds: null };
  if (!has(fields, 'timespent')) return { state: 'UNAVAILABLE', seconds: null };
  const v = fields.timespent;
  if (v === null) return { state: 'ABSENT', seconds: null };
  // Jira reports whole seconds; anything else is an unexpected format, so it is not guessed at.
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return { state: 'UNAVAILABLE', seconds: null };
  return { state: v > 0 ? 'AVAILABLE' : 'ABSENT', seconds: v };
}

/**
 * Jira resolution name, as recorded. Never interpreted.
 * @param {any} fields
 * @param {boolean} detailsLoaded
 * @returns {ResolutionEvidence}
 */
export function resolutionEvidence(fields, detailsLoaded) {
  if (!detailsLoaded) return { state: 'NOT_RETRIEVED', name: null };
  if (!has(fields, 'resolution')) return { state: 'UNAVAILABLE', name: null };
  if (fields.resolution === null) return { state: 'ABSENT', name: null };
  const name = clip(fields.resolution?.name, 60);
  return name ? { state: 'AVAILABLE', name } : { state: 'UNAVAILABLE', name: null };
}

/**
 * Development-evidence state from the existing evidence result.
 * @param {{ state: string, count?: number }} evidence
 * @returns {{ state: 'AVAILABLE'|'ABSENT'|'UNAVAILABLE'|'LIMITED'|'NOT_CHECKED', count: number|null }}
 */
export function developmentCoverage(evidence) {
  switch (evidence?.state) {
    case 'LOADED': {
      const count = typeof evidence.count === 'number' ? evidence.count : 0;
      return { state: count > 0 ? 'AVAILABLE' : 'ABSENT', count };
    }
    case 'ERROR': return { state: 'UNAVAILABLE', count: null };
    case 'NOT_LOADED': return { state: 'LIMITED', count: null };
    default: return { state: 'NOT_CHECKED', count: null };
  }
}

/**
 * The full coverage record for one work item.
 * @param {import('./relations.js').WorkItem} item
 * @param {boolean} done existing completion rule (classify.isDone)
 * @param {{ state: string, count?: number }} evidence existing development evidence for the item
 */
export function buildCoverage(item, done, evidence) {
  const attachments = item.attachments ?? attachmentEvidence(null, false);
  return {
    workflow: {
      done,
      status: item.status?.name ?? null,
      statusCategory: item.status?.statusCategory?.key ?? null,
      resolution: item.resolution ?? resolutionEvidence(null, false),
      resolvedAt: item.resolvedAt ?? null,
    },
    attachments,
    timeSpent: item.timeSpent ?? timeSpentEvidence(null, false),
    deliverable: {
      state: attachments.state,
      candidateCount: attachments.count,
      confirmed: /** @type {false} */ (false),
      sources: ['ATTACHMENT'],
    },
    development: developmentCoverage(evidence),
    verification: { state: /** @type {'NOT_ESTABLISHED'} */ ('NOT_ESTABLISHED') },
  };
}
