/**
 * Build the RemedyTrail view model for one incident / PIR work item.
 * Read-only: Jira REST GETs/searches and Teamwork Graph queries only.
 *
 * 1. Jira REST: the opened work item, its issue links (type + direction) and subtasks.
 * 1b. PIRs only: bounded one-hop discovery through the linked/primary incident (discovery.js).
 * 2. Jira REST: one bounded JQL search for owner/due/dates of related items, plus children.
 *    If it fails, related items keep the abbreviated data from step 1 and the result is partial.
 * 3. Classify: only configured action work types are corrective actions.
 * 4. Teamwork Graph: development artifacts per related work item, corrective actions first, within
 *    one shared cap (bounded, isolated failures). Checking an unclassified item never makes it an action.
 * 5. Follow-through classification and overview metrics, computed only from retrieved data.
 * 6. Evidence coverage per row (evidence.js): workflow, attachments, time spent, possible
 *    deliverables, development, and verification (never established automatically).
 */
import { ARTIFACTS_OPERATION, ARTIFACTS_QUERY, jiraIssueAri } from './queries.js';
import { GraphError, isDocumentValidationError } from './graph.js';
import { JiraError } from './jira.js';
import { collectDirectRelations, discoveryOf, mergeSearchResults, toWorkItem } from './relations.js';
import {
  DEFAULT_DISCOVERY_CONFIG, discoverViaIncidents, findPrimaryIncidentFieldIds, isPir, loadFieldList, loadFieldValues,
} from './discovery.js';
import { DEFAULT_COMPLETENESS_CONFIG, assessCompleteness, findCompletenessFieldIds } from './completeness.js';
import {
  ageDays, dueState, evidenceCount, evidenceItems, evidenceSignals,
  followThrough, groupEvidence, isCorrectiveAction, isDone, summarizeEvidence,
} from './classify.js';
import { resolveClassifierConfig } from './classifier-config.js';
import { buildCoverage } from './evidence.js';

/**
 * Upper bound on work items whose development evidence is fetched in one panel load. Corrective
 * actions are checked first; any remaining budget is used for unclassified related work (M1.5).
 * The cap itself is unchanged from M1, so the worst-case request volume is unchanged.
 */
export const MAX_ACTIONS_WITH_EVIDENCE = 30;
export const MAX_ITEMS_WITH_EVIDENCE = MAX_ACTIONS_WITH_EVIDENCE;
const EVIDENCE_CONCURRENCY = 3;
const EVIDENCE_MAX_PAGES = 4;

export const SCOPE_CAVEAT =
  'Only work items you can view in Jira are listed. Delivery evidence comes from Teamwork Graph, ' +
  'which omits items you or the app cannot read without reporting an error, so missing evidence may be incomplete.';

export const EVIDENCE_DISCLAIMER =
  'Jira status, pull requests, builds and deployments are separate signals. None of them, alone or together, ' +
  'proves that the incident cause is remediated in production.';

/**
 * @param {{
 *   jira: ReturnType<typeof import('./jira.js').createJiraClient>,
 *   graph: ReturnType<typeof import('./graph.js').createGraphClient>,
 * }} clients
 * @param {{ cloudId: string, issueId: string, now?: Date, config?: unknown, configError?: { kind: string }|null, discoveryConfig?: import('./discovery.js').DiscoveryConfig, completenessConfig?: import('./completeness.js').CompletenessConfig }} input
 */
export async function buildTrail({ jira, graph }, { cloudId, issueId, now = new Date(), config = null, configError = null, discoveryConfig = DEFAULT_DISCOVERY_CONFIG, completenessConfig = DEFAULT_COMPLETENESS_CONFIG }) {
  /** @type {string[]} */
  const warnings = [];
  let detailsPartial = false;

  // 1. The opened work item. Failure here fails the panel: nothing meaningful can be shown.
  if (!/^\d+$/.test(String(issueId))) throw new Error('A numeric Jira issue id is required');
  const issue = await jira.getIssue(issueId);
  const incident = toWorkItem(issue, true);
  if (!incident) throw new JiraError('NO_DATA', 'Jira returned an issue without a valid id');
  const related = collectDirectRelations(issue);

  // 1a. PIRs only: field metadata (GET /field) and the PIR field values (one GET issue) are loaded
  // once and shared by discovery and completeness. Non-PIR work items make neither call.
  /** @type {{ list: any[]|null, errorKind: string|null }} */
  let fieldList = { list: null, errorKind: null };
  /** @type {{ values: Record<string, unknown>|null, errorKind: string|null }} */
  let fieldValues = { values: null, errorKind: null };
  if (isPir(incident, discoveryConfig)) {
    fieldList = await loadFieldList(jira);
    const ids = fieldList.list
      ? [...new Set([
          ...findPrimaryIncidentFieldIds(fieldList.list, discoveryConfig.primaryIncidentFieldNames),
          ...findCompletenessFieldIds(fieldList.list, completenessConfig).map((f) => f.id),
        ])]
      : [];
    fieldValues = await loadFieldValues(jira, incident.id, ids, 'jira.getPirFields');
  }

  // 1b. PIRs: one extra hop through the linked / primary incident. Failures stay local.
  const discovery = await discoverViaIncidents(jira, { issue, root: incident, related, config: discoveryConfig, fieldList, fieldValues });
  warnings.push(...discovery.warnings);

  // 1c. PIRs: evidence-based completeness of the four review fields (read-only, same retrieved values).
  const completeness = assessCompleteness({ root: incident, discovery, fieldList, fieldValues, config: completenessConfig, discoveryConfig });

  // 2. Details for related items + children, in one bounded search.
  try {
    const { issues, truncated } = await jira.searchRelated({ parentId: incident.id, ids: [...related.keys()] });
    mergeSearchResults(related, issues, incident.id, incident.key);
    if (truncated) warnings.push('Only the first 100 related work items were loaded.');
  } catch (err) {
    if (!(err instanceof JiraError)) throw err;
    detailsPartial = true;
    warnings.push(
      err.kind === 'RATE_LIMITED'
        ? 'Jira is rate limiting requests, so owners, due dates and child work items could not be loaded. Try again shortly.'
        : 'Owners, due dates and child work items could not be loaded from Jira. Links and subtasks are shown with limited details.',
    );
  }
  const stillAbbreviated = [...related.values()].filter((e) => !e.item.detailsLoaded).length;
  if (!detailsPartial && stillAbbreviated > 0) {
    detailsPartial = true;
    warnings.push(`${stillAbbreviated} related work item(s) could not be loaded in full; owner and due date are unknown for them.`);
  }

  // 3. Classify. The configured work-type set is validated first; an invalid or unavailable
  // configuration falls back to the documented defaults and says so, never to an empty set.
  const classifier = resolveClassifierConfig(config, { error: configError });
  if (classifier.state === 'FALLBACK') {
    warnings.push(classifier.fallbackReason === 'CONFIGURATION_UNAVAILABLE'
      ? 'Saved corrective-action configuration could not be loaded; RemedyTrail defaults are active.'
      : 'Corrective-action configuration was not valid; RemedyTrail defaults are active.');
  }
  warnings.push(...classifier.warnings);
  const entries = [...related.values()];
  /** @type {import('./relations.js').RelatedEntry[]} */
  const actionEntries = [];
  /** @type {import('./relations.js').RelatedEntry[]} */
  const otherEntries = [];
  for (const e of entries) (isCorrectiveAction(e.item, classifier) ? actionEntries : otherEntries).push(e);
  if (actionEntries.length > MAX_ACTIONS_WITH_EVIDENCE) {
    warnings.push(`Delivery evidence was loaded for the first ${MAX_ACTIONS_WITH_EVIDENCE} of ${actionEntries.length} corrective actions.`);
  }

  // 4. Development evidence: one shared budget, corrective actions first, then unclassified related
  // work in list order. Same cap and concurrency as before, so the worst case is unchanged.
  const checked = [...actionEntries, ...otherEntries].slice(0, MAX_ITEMS_WITH_EVIDENCE);
  const loadedById = new Map();
  /** @type {EvidenceGate} */
  const gate = { invalidDocument: null, skipped: 0 };
  await mapLimit(checked, EVIDENCE_CONCURRENCY, async ({ item }) => {
    loadedById.set(item.id, await loadEvidence(graph, cloudId, item.id, gate));
  });
  if (gate.invalidDocument) {
    warnings.push(gate.skipped > 0
      ? `Teamwork Graph rejected RemedyTrail's development-evidence query, so it was not sent for ${gate.skipped} more work item(s). Their development evidence is unavailable, not absent.`
      : "Teamwork Graph rejected RemedyTrail's development-evidence query. Development evidence is unavailable, not absent.");
  }
  /** @param {import('./relations.js').WorkItem} item */
  const evidenceFor = (item) => loadedById.get(item.id) ?? { state: /** @type {const} */ ('NOT_LOADED') };

  // 5 + 6. Follow-through (actions only) and evidence coverage (every row).
  const actions = actionEntries.map(({ item, relations, paths }) => {
    const evidence = evidenceFor(item);
    const ev = evidenceView(item, evidence);
    return {
      ...rowFields(item, relations, paths, now),
      followThrough: followThrough(item, evidence, now),
      evidence: ev,
      coverage: buildCoverage(item, isDone(item), ev),
    };
  });

  const evidenceFailed = actions.filter((a) => a.evidence.state === 'ERROR').length;
  const evidenceSkipped = actions.filter((a) => a.evidence.state === 'NOT_LOADED').length;
  if (evidenceFailed > 0) warnings.push(`Delivery evidence could not be loaded for ${evidenceFailed} corrective action(s).`);

  const relatedRows = otherEntries.map(({ item, relations, paths }) => {
    const ev = evidenceView(item, evidenceFor(item));
    return { ...rowFields(item, relations, paths, now), evidence: ev, coverage: buildCoverage(item, isDone(item), ev) };
  });
  const relatedFailed = relatedRows.filter((r) => r.evidence.state === 'ERROR').length;
  const relatedSkipped = relatedRows.filter((r) => r.evidence.state === 'NOT_LOADED').length;
  if (relatedFailed > 0) warnings.push(`Development evidence could not be loaded for ${relatedFailed} unclassified related work item(s).`);
  if (relatedSkipped > 0) warnings.push(`Development evidence was not checked for ${relatedSkipped} unclassified related work item(s) because the limit of ${MAX_ITEMS_WITH_EVIDENCE} checks per load was reached.`);

  return {
    state: 'OK',
    generatedAt: now.toISOString(),
    incident: {
      id: incident.id,
      key: incident.key,
      summary: incident.summary,
      issueType: incident.issueType.name,
      status: incident.status.name,
      statusCategory: incident.status.statusCategory.key,
    },
    overview: {
      relatedCount: entries.length,
      directCount: entries.filter((e) => discoveryOf(e) === 'DIRECT').length,
      discoveredCount: entries.filter((e) => discoveryOf(e) === 'LINKED_INCIDENT').length,
      actionCount: actions.length,
      openCount: actions.filter((a) => !a.done).length,
      overdueCount: actions.filter((a) => a.followThrough.classification === 'OVERDUE').length,
      withEvidenceCount: actions.filter((a) => a.evidence.state === 'LOADED' && /** @type {any} */ (a.evidence).count > 0).length,
      evidenceUnknownCount: evidenceFailed + evidenceSkipped,
    },
    actions,
    related: relatedRows,
    discovery: {
      applies: discovery.applies,
      primaryField: discovery.primaryField,
      basis: discovery.basis,
      incidents: discovery.incidents,
      ineligibleIncidentLinks: discovery.ineligibleIncidentLinks,
      linkedIncidentCount: discovery.linkedIncidentCount,
      rules: discovery.rules,
    },
    completeness,
    classifier: {
      // `source` is kept for existing consumers: only a valid configured set is 'CONFIGURED'.
      source: classifier.state === 'CONFIGURED' ? 'CONFIGURED' : 'DEFAULT',
      state: classifier.state,
      actionIssueTypes: [...classifier.actionIssueTypes],
      defaults: [...classifier.defaults],
      fallbackReason: classifier.fallbackReason,
      warnings: [...classifier.warnings],
    },
    partial: { details: detailsPartial, evidence: evidenceFailed + evidenceSkipped > 0, discovery: discovery.partial },
    warnings,
    caveat: SCOPE_CAVEAT,
    disclaimer: EVIDENCE_DISCLAIMER,
  };
}

/**
 * Display fields shared by actions and other related items.
 * @param {import('./relations.js').WorkItem} item
 * @param {import('./relations.js').Relation[]} relations
 * @param {import('./relations.js').Path[]} paths
 * @param {Date} now
 */
function rowFields(item, relations, paths, now) {
  return {
    id: item.id,
    key: item.key,
    summary: item.summary,
    issueType: item.issueType.name,
    relations,
    // Provenance: every route by which this record was found (1 step = direct, 2 = via incident).
    discovery: paths.some((p) => p.length === 1) ? 'DIRECT' : 'LINKED_INCIDENT',
    paths: paths.map((p) => p.map((s) => ({ fromId: s.fromId, fromKey: s.fromKey, kind: s.relation.kind, label: s.relation.label, linkType: s.relation.linkType, direction: s.relation.direction }))),
    owner: item.assignee ? { accountId: item.assignee.accountId, name: item.assignee.displayName } : null,
    status: item.status.name,
    statusCategory: item.status.statusCategory.key,
    done: isDone(item),
    dueAt: item.dueAt,
    dueState: dueState(item, now),
    ageDays: ageDays(item, now),
    createdAt: item.createdAt,
    resolvedAt: item.resolvedAt,
    detailsLoaded: item.detailsLoaded,
  };
}

/**
 * Panel-safe development-evidence object for one work item (same shape for actions and related work).
 * @param {import('./relations.js').WorkItem} item
 * @param {{ state: 'LOADED', groups: ReturnType<typeof groupEvidence>, truncated: boolean } | { state: 'ERROR', errorKind: string, requestId: string|null } | { state: 'NOT_LOADED' }} evidence
 */
function evidenceView(item, evidence) {
  if (evidence.state === 'LOADED') {
    const g = evidence.groups;
    return {
      state: /** @type {const} */ ('LOADED'),
      truncated: evidence.truncated,
      count: evidenceCount(g),
      summary: summarizeEvidence(g),
      signals: evidenceSignals(item, g),
      counts: { pullRequests: g.pullRequests.length, mergedPullRequests: g.pullRequests.filter((p) => String(p.status).toUpperCase() === 'MERGED').length, commits: g.commits.length, branches: g.branches.length, builds: g.builds.length, deployments: g.deployments.length, repositories: g.repositories.length },
      ...evidenceItems(g),
    };
  }
  return {
    state: evidence.state,
    errorKind: evidence.state === 'ERROR' ? evidence.errorKind : null,
    requestId: evidence.state === 'ERROR' ? evidence.requestId : null,
    signals: evidenceSignals(item, null),
  };
}

/**
 * Per-load latch: once Teamwork Graph rejects the query document itself (GraphQL validation), the
 * identical document is not sent again in this load. Requests already in flight (at most
 * EVIDENCE_CONCURRENCY) still complete; every affected item is ERROR (unavailable), never empty.
 * @typedef {{ invalidDocument: { errorKind: string } | null, skipped: number }} EvidenceGate
 */

/**
 * @param {ReturnType<typeof import('./graph.js').createGraphClient>} graph
 * @param {string} cloudId
 * @param {string} issueId
 * @param {EvidenceGate} gate
 * @returns {Promise<{ state: 'LOADED', groups: ReturnType<typeof groupEvidence>, truncated: boolean } | { state: 'ERROR', errorKind: string, requestId: string|null }>}
 */
async function loadEvidence(graph, cloudId, issueId, gate) {
  if (gate.invalidDocument) {
    gate.skipped += 1;
    return { state: 'ERROR', errorKind: gate.invalidDocument.errorKind, requestId: null };
  }
  try {
    const { nodes, truncated } = await graph.paginate(ARTIFACTS_QUERY, ARTIFACTS_OPERATION, 'jiraWorkItemDevelopmentArtifacts', { id: jiraIssueAri(cloudId, issueId) }, { maxPages: EVIDENCE_MAX_PAGES });
    return { state: 'LOADED', groups: groupEvidence(nodes), truncated };
  } catch (err) {
    if (!(err instanceof GraphError)) throw err;
    if (isDocumentValidationError(err)) gate.invalidDocument = { errorKind: err.kind };
    return { state: 'ERROR', errorKind: err.kind, requestId: err.requestId ?? null };
  }
}

/**
 * Turn any thrown error into a panel-safe error result (no stack traces or messages to the UI).
 * @param {unknown} err
 */
export function toErrorResult(err) {
  if (err instanceof JiraError) {
    return { state: 'ERROR', source: 'JIRA', errorKind: err.kind, retryable: err.retryable, requestId: err.requestId ?? null };
  }
  if (err instanceof GraphError) {
    return { state: 'ERROR', source: 'TEAMWORK_GRAPH', errorKind: err.kind, retryable: err.retryable, requestId: err.requestId ?? null };
  }
  return { state: 'ERROR', source: null, errorKind: 'UNEXPECTED', retryable: false, requestId: null };
}

/**
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
