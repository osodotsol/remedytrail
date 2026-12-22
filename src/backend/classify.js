/**
 * Decide which related work items are corrective actions.
 *
 * Constraints established in P0 research:
 *  - Atlassian documents no Jira construct called "Priority action" or
 *    "Improvement action" (JSM PIRs link to incidents via a "Primary incident"
 *    field; actions are not described).
 *  - jiraWorkItemHierarchy's LINKED kind does not expose the Jira link type name
 *    ("Relates", "Causes", ...) or its direction.
 *
 * So RemedyTrail never treats "related" as "corrective action". An item is an
 * action only when its *issue type name* matches the configured action types.
 * Everything else is reported separately as related-but-unclassified.
 */
import { canonicalWorkType } from './discovery.js';
import { ARTIFACT_ALIASES } from './queries.js';

/**
 * Documented RemedyTrail defaults. These are team conventions, NOT Atlassian-defined types.
 * A configured set can be supplied through the validated model in classifier-config.js; when no
 * configuration is supplied, or it is invalid or unavailable, these defaults are active.
 */
export const DEFAULT_CLASSIFIER_CONFIG = Object.freeze({
  actionIssueTypes: ['Priority action', 'Improvement action', 'Corrective action'],
});

/**
 * @typedef {{ actionIssueTypes: readonly string[] }} ClassifierConfig
 */

const norm = (/** @type {unknown} */ s) => String(s ?? '').trim().toLowerCase();

/**
 * Is this related work item a corrective-action candidate?
 *
 * Matches the work-type name against the active list using `canonicalWorkType` on both sides
 * (trim, strip a leading Jira "[System]" marker, collapse whitespace, lowercase), so display
 * formatting does not change the result. Subtasks are never classified automatically: a subtask
 * counts only when its work type is in the active list.
 * @param {{ issueType?: { name?: string|null } }} item
 * @param {ClassifierConfig} config
 */
export function isCorrectiveAction(item, config = DEFAULT_CLASSIFIER_CONFIG) {
  const type = canonicalWorkType(item?.issueType?.name);
  if (!type) return false;
  const list = Array.isArray(config?.actionIssueTypes) ? config.actionIssueTypes : DEFAULT_CLASSIFIER_CONFIG.actionIssueTypes;
  return list.some((t) => canonicalWorkType(t) === type);
}

/** Status category key used by Jira for completed work. */
const DONE_CATEGORY = 'done';

/**
 * @param {{ status?: { statusCategory?: { key?: string|null } }, resolvedAt?: string|null }} item
 */
export function isDone(item) {
  return norm(item?.status?.statusCategory?.key) === DONE_CATEGORY || Boolean(item?.resolvedAt);
}

/**
 * Overdue = has a due date, is not done, and today's UTC date is after the due date.
 * Jira due dates are calendar dates; comparing UTC calendar dates avoids flagging an
 * item overdue on its due day. (Site timezone handling is a known P1 refinement.)
 * @param {{ dueAt?: string|null }} item
 * @param {Date} now
 */
export function dueState(item, now) {
  if (!item?.dueAt) return 'NO_DUE_DATE';
  const due = new Date(item.dueAt);
  if (Number.isNaN(due.getTime())) return 'NO_DUE_DATE';
  if (isDone(/** @type {any} */ (item))) return 'DONE';
  const dueDay = due.toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  if (today > dueDay) return 'OVERDUE';
  if (today === dueDay) return 'DUE_TODAY';
  return 'UPCOMING';
}

/**
 * Build and deployment states arrive under response aliases (see queries.ARTIFACT_ALIASES) because
 * their schema types differ (String vs the ExternalDeploymentState enum). Map the alias to the
 * internal `state` property; enum values arrive as JSON strings. Only the alias is read: an
 * unaliased `state` is never requested, so it is ignored rather than trusted.
 * @param {any} node
 * @param {string} alias
 */
function withAliasedState(node, alias) {
  const { [alias]: value, state: _unrequested, ...rest } = node;
  return { ...rest, state: typeof value === 'string' && value ? value : null };
}

/**
 * Group development-artifact nodes by type and produce a cautious summary.
 * Wording rule: evidence of development activity is never described as proof
 * that the problem is fixed in production.
 * @param {any[]} nodes raw nodes as returned for queries.ARTIFACTS_QUERY
 */
export function groupEvidence(nodes) {
  /** @type {{ pullRequests: any[], commits: any[], branches: any[], builds: any[], deployments: any[], repositories: any[], other: number }} */
  const g = { pullRequests: [], commits: [], branches: [], builds: [], deployments: [], repositories: [], other: 0 };
  const seen = new Set();
  for (const n of nodes) {
    if (!n || (n.id && seen.has(n.id))) continue;
    if (n.id) seen.add(n.id);
    switch (n.__typename) {
      case 'ExternalPullRequest': g.pullRequests.push(n); break;
      case 'ExternalCommit': g.commits.push(n); break;
      case 'ExternalBranch': g.branches.push(n); break;
      case 'ExternalBuild': g.builds.push(withAliasedState(n, ARTIFACT_ALIASES.buildState)); break;
      case 'ExternalDeployment': g.deployments.push(withAliasedState(n, ARTIFACT_ALIASES.deploymentState)); break;
      case 'ExternalRepository': g.repositories.push(n); break;
      default: g.other += 1;
    }
  }
  return g;
}

/**
 * @param {ReturnType<typeof groupEvidence>} g
 * @returns {string}
 */
export function summarizeEvidence(g) {
  const parts = [];
  if (g.pullRequests.length) {
    const merged = g.pullRequests.filter((p) => p.status === 'MERGED').length;
    parts.push(`${g.pullRequests.length} pull request${g.pullRequests.length === 1 ? '' : 's'}${merged ? ` (${merged} merged)` : ''}`);
  }
  if (g.commits.length) parts.push(`${g.commits.length} commit${g.commits.length === 1 ? '' : 's'}`);
  if (g.branches.length) parts.push(`${g.branches.length} branch${g.branches.length === 1 ? '' : 'es'}`);
  if (g.builds.length) parts.push(`${g.builds.length} build${g.builds.length === 1 ? '' : 's'}`);
  if (g.deployments.length) {
    const prodOk = g.deployments.filter((d) => d.state === 'SUCCESSFUL' && d.environment?.type === 'PRODUCTION').length;
    parts.push(`${g.deployments.length} deployment${g.deployments.length === 1 ? '' : 's'}${prodOk ? ` (${prodOk} successful to a production environment)` : ''}`);
  }
  if (parts.length === 0) return 'No linked delivery evidence found';
  return `Linked delivery evidence: ${parts.join(', ')}`;
}

// ---------------------------------------------------------------------------
// M1: evidence signals, follow-through classification, age.
// ---------------------------------------------------------------------------

/**
 * Independent facts about one action. Each is reported separately because none of them, alone
 * or together, proves the incident cause is remediated in production.
 * @param {{ status?: { statusCategory?: { key?: string|null } }, resolvedAt?: string|null }} item
 * @param {ReturnType<typeof groupEvidence>|null} g null when evidence was not loaded
 */
export function evidenceSignals(item, g) {
  const succeeded = (/** @type {any} */ x) => String(x?.state ?? '').toUpperCase() === 'SUCCESSFUL';
  return {
    jiraDone: isDone(/** @type {any} */ (item)),
    prExists: Boolean(g && g.pullRequests.length > 0),
    prMerged: Boolean(g && g.pullRequests.some((p) => String(p.status ?? '').toUpperCase() === 'MERGED')),
    buildSucceeded: Boolean(g && g.builds.some(succeeded)),
    deploymentExists: Boolean(g && g.deployments.length > 0),
    deploymentSucceeded: Boolean(g && g.deployments.some(succeeded)),
    productionDeploymentSucceeded: Boolean(g && g.deployments.some((d) => succeeded(d) && d.environment?.type === 'PRODUCTION')),
  };
}

/** Total artifacts that count as delivery evidence (repositories alone do not). */
export function evidenceCount(/** @type {ReturnType<typeof groupEvidence>} */ g) {
  return g.pullRequests.length + g.commits.length + g.branches.length + g.builds.length + g.deployments.length;
}

export const FOLLOW_THROUGH = Object.freeze({
  OVERDUE: 'OVERDUE',
  IN_PROGRESS: 'IN_PROGRESS',
  DELIVERED_EVIDENCE_LINKED: 'DELIVERED_EVIDENCE_LINKED',
  DONE_EVIDENCE_UNAVAILABLE: 'DONE_EVIDENCE_UNAVAILABLE',
  NEEDS_ATTENTION: 'NEEDS_ATTENTION',
});

/**
 * Follow-through classification for one corrective action.
 *
 * Done in Jira:
 *   - a merged PR, successful build or successful deployment is linked  -> DELIVERED_EVIDENCE_LINKED
 *   - otherwise (nothing linked, only open work, or evidence not loaded) -> DONE_EVIDENCE_UNAVAILABLE
 * Not done:
 *   - past its due date                                                  -> OVERDUE
 *   - no owner or no due date                                            -> NEEDS_ATTENTION
 *   - otherwise                                                          -> IN_PROGRESS
 * Reasons explain the decision in plain words. Nothing here claims the incident is fixed.
 *
 * @param {{ assignee?: any, dueAt?: string|null, status?: any, resolvedAt?: string|null, detailsLoaded?: boolean }} item
 * @param {{ state: 'LOADED'|'ERROR'|'NOT_LOADED', groups?: ReturnType<typeof groupEvidence> }} evidence
 * @param {Date} now
 * @returns {{ classification: keyof typeof FOLLOW_THROUGH, reasons: string[] }}
 */
export function followThrough(item, evidence, now) {
  const g = evidence.state === 'LOADED' ? evidence.groups ?? null : null;
  const s = evidenceSignals(/** @type {any} */ (item), g);
  /** @type {string[]} */
  const reasons = [];

  if (s.jiraDone) {
    if (s.prMerged || s.buildSucceeded || s.deploymentSucceeded) {
      if (s.prMerged) reasons.push('Merged pull request linked');
      if (s.buildSucceeded) reasons.push('Successful build linked');
      if (s.deploymentSucceeded) reasons.push(s.productionDeploymentSucceeded ? 'Successful production deployment linked' : 'Successful deployment linked');
      return { classification: 'DELIVERED_EVIDENCE_LINKED', reasons };
    }
    if (evidence.state !== 'LOADED') reasons.push('Delivery evidence could not be loaded');
    else if (g && evidenceCount(g) > 0) reasons.push('Linked work exists, but nothing merged, built or deployed successfully');
    else reasons.push('No linked delivery evidence found');
    return { classification: 'DONE_EVIDENCE_UNAVAILABLE', reasons };
  }

  const due = dueState(/** @type {any} */ (item), now);
  const known = item.detailsLoaded !== false; // owner/due unknown when Jira details could not be loaded
  if (known && !item.assignee) reasons.push('No owner');
  if (known && !item.dueAt) reasons.push('No due date');
  if (due === 'OVERDUE') {
    reasons.unshift(`Due ${String(item.dueAt).slice(0, 10)}, ${daysBetween(String(item.dueAt), now)} day(s) ago`);
    return { classification: 'OVERDUE', reasons };
  }
  if (reasons.length > 0) return { classification: 'NEEDS_ATTENTION', reasons };
  if (!known) reasons.push('Owner and due date could not be loaded');
  return { classification: 'IN_PROGRESS', reasons };
}

/** Whole UTC days from `isoDate` to `now` (0 if in the future or invalid). */
function daysBetween(/** @type {string} */ isoDate, /** @type {Date} */ now) {
  const t = Date.parse(isoDate.length === 10 ? `${isoDate}T00:00:00Z` : isoDate);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - t) / 86400000));
}

/**
 * Age in whole days: created -> resolved for done work, created -> now otherwise.
 * @param {{ createdAt?: string|null, resolvedAt?: string|null }} item
 * @param {Date} now
 * @returns {number|null}
 */
export function ageDays(item, now) {
  const start = Date.parse(String(item?.createdAt ?? ''));
  if (Number.isNaN(start)) return null;
  const endParsed = Date.parse(String(item?.resolvedAt ?? ''));
  const end = Number.isNaN(endParsed) ? now.getTime() : endParsed;
  return Math.max(0, Math.floor((end - start) / 86400000));
}

/**
 * Only http(s) URLs are passed to the UI; anything else (javascript:, data:, relative) is dropped.
 * @param {unknown} url
 * @returns {string|null}
 */
export function safeUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const clip = (/** @type {unknown} */ v, /** @type {number} */ n) => (typeof v === 'string' && v.trim() ? (v.length > n ? `${v.slice(0, n - 1)}…` : v) : null);

/** Max artifacts listed per action in the panel (counts still cover all loaded artifacts). */
export const MAX_EVIDENCE_ITEMS = 20;

/**
 * Flatten grouped evidence into display rows: actual type, title, status and a safe URL.
 * Ordered by strength of evidence: deployments, builds, pull requests, commits, branches.
 * @param {ReturnType<typeof groupEvidence>} g
 */
export function evidenceItems(g) {
  const repoName = new Map(g.repositories.map((r) => [r.id, clip(r.name, 80)]));
  const rows = [
    ...g.deployments.map((d) => ({ type: 'DEPLOYMENT', id: d.id, title: clip(d.displayName, 120) ?? 'Deployment', status: clip(d.state, 30), url: safeUrl(d.url), detail: [clip(d.environment?.displayName, 60), clip(d.environment?.type, 20)].filter(Boolean).join(' · ') || null, at: d.lastUpdatedAt ?? null })),
    ...g.builds.map((b) => ({ type: 'BUILD', id: b.id, title: clip(b.displayName, 120) ?? (b.buildNumber != null ? `Build #${b.buildNumber}` : 'Build'), status: clip(b.state, 30), url: safeUrl(b.url), detail: b.buildNumber != null ? `#${b.buildNumber}` : null, at: b.lastUpdatedAt ?? null })),
    ...g.pullRequests.map((p) => ({ type: 'PULL_REQUEST', id: p.id, title: clip(p.title, 120) ?? 'Pull request', status: clip(p.status, 30), url: safeUrl(p.url), detail: [clip(p.displayId, 20), repoName.get(p.containerId) ?? null].filter(Boolean).join(' · ') || null, at: p.lastUpdatedAt ?? null })),
    ...g.commits.map((c) => ({ type: 'COMMIT', id: c.id, title: clip(String(c.message ?? '').split('\n')[0], 120) ?? 'Commit', status: null, url: safeUrl(c.url), detail: [clip(c.displayId, 20), repoName.get(c.containerId) ?? null].filter(Boolean).join(' · ') || null, at: c.createdAt ?? null })),
    ...g.branches.map((b) => ({ type: 'BRANCH', id: b.id, title: clip(b.name, 120) ?? 'Branch', status: null, url: safeUrl(b.url), detail: repoName.get(b.containerId) ?? null, at: b.lastUpdatedAt ?? null })),
  ];
  return { items: rows.slice(0, MAX_EVIDENCE_ITEMS), hiddenCount: Math.max(0, rows.length - MAX_EVIDENCE_ITEMS) };
}
