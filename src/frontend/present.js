/**
 * Pure presentation helpers for the RemedyTrail panel (no JSX, unit-tested in test/present.test.js).
 * All wording rules live here: evidence is never described as proof that the incident is fixed.
 */

export const COPY = {
  brand: 'RemedyTrail',
  tagline: 'From incident lessons to verified fixes',
  loading: 'Loading remediation trail…',
  noRelatedTitle: 'No related work items',
  noRelatedBody: 'This work item has no linked work items, subtasks or child work items that you can view.',
  noActionsTitle: 'No corrective-action candidates found',
  noActionsBody: (/** @type {number} */ n) =>
    `${n} related work item${n === 1 ? ' was' : 's were'} found, but none has a configured corrective-action work type. They are listed below as unclassified related work and are not counted.`,
  noEvidence: 'No linked delivery evidence found.',
  evidenceUnavailable: 'Delivery evidence could not be loaded.',
  evidenceNotLoaded: 'Delivery evidence was not loaded (action limit reached).',
  evidenceLabel: 'Evidence status: not yet verified against live development data.',
  quietNone: 'Not done; no attachment, logged time or development artifact was returned',
};

/** Follow-through classification → label + Lozenge appearance (classic appearances only). */
export const FOLLOW_THROUGH_UI = {
  OVERDUE: { label: 'Overdue', appearance: 'removed' },
  NEEDS_ATTENTION: { label: 'Needs attention', appearance: 'moved' },
  IN_PROGRESS: { label: 'In progress', appearance: 'inprogress' },
  DELIVERED_EVIDENCE_LINKED: { label: 'Delivered evidence linked', appearance: 'success' },
  DONE_EVIDENCE_UNAVAILABLE: { label: 'Done, evidence unavailable', appearance: 'default' },
};

/** Jira status category → Lozenge appearance. */
export const STATUS_APPEARANCE = { done: 'success', indeterminate: 'inprogress', new: 'new' };

export const ARTIFACT_LABEL = {
  DEPLOYMENT: 'Deployment',
  BUILD: 'Build',
  PULL_REQUEST: 'Pull request',
  COMMIT: 'Commit',
  BRANCH: 'Branch',
};

/** Artifact state → Lozenge appearance. Unknown states stay neutral. */
export function artifactAppearance(/** @type {string|null} */ status) {
  switch (String(status ?? '').toUpperCase()) {
    case 'SUCCESSFUL':
    case 'MERGED':
      return 'success';
    case 'FAILED':
    case 'ROLLED_BACK':
    case 'DECLINED':
      return 'removed';
    case 'IN_PROGRESS':
    case 'PENDING':
    case 'OPEN':
      return 'inprogress';
    default:
      return 'default';
  }
}

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * Browse URL for a Jira work item, or null. Built only from the host's https site URL and a
 * validated issue key, so untrusted data can never inject a link target.
 * @param {string|null|undefined} siteUrl
 * @param {string|null|undefined} key
 */
export function issueUrl(siteUrl, key) {
  if (!siteUrl || !key || !KEY.test(key)) return null;
  try {
    const u = new URL(siteUrl);
    if (u.protocol !== 'https:') return null;
    return `${u.origin}/browse/${encodeURIComponent(key)}`;
  } catch {
    return null;
  }
}

/** 'YYYY-MM-DD' or '—'. */
export function fmtDate(/** @type {string|null|undefined} */ iso) {
  return iso ? String(iso).slice(0, 10) : '—';
}

/** "5d", "0d" or "—". */
export function fmtAge(/** @type {number|null|undefined} */ days) {
  return typeof days === 'number' ? `${days}d` : '—';
}

/** Local date + time for the "last refreshed" label. */
export function fmtRefreshed(/** @type {string} */ iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const plural = (/** @type {number} */ n, /** @type {string} */ one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One-line evidence summary for the actions table.
 * @param {any} evidence action.evidence from the resolver
 */
export function evidenceCell(evidence) {
  if (!evidence || evidence.state === 'ERROR') return { text: 'Unavailable', tone: 'warning' };
  if (evidence.state === 'NOT_LOADED') return { text: 'Not loaded', tone: 'subtle' };
  const c = evidence.counts ?? {};
  const parts = [];
  if (c.pullRequests) parts.push(`${plural(c.pullRequests, 'PR')}${c.mergedPullRequests ? ` (${c.mergedPullRequests} merged)` : ''}`);
  if (c.builds) parts.push(plural(c.builds, 'build'));
  if (c.deployments) parts.push(plural(c.deployments, 'deployment'));
  if (c.commits) parts.push(plural(c.commits, 'commit'));
  if (c.branches) parts.push(plural(c.branches, 'branch', 'branches'));
  if (parts.length === 0) return { text: 'None linked', tone: 'subtle' };
  return { text: parts.join(' · ') + (evidence.truncated ? ' +' : ''), tone: 'normal' };
}

/**
 * The separate facts behind an action, each shown on its own so none is mistaken for proof.
 * @param {any} signals evidence.signals
 * @param {boolean} evidenceLoaded
 * @returns {{ label: string, met: boolean|null }[]} met=null when evidence is unknown
 */
export function signalChips(signals, evidenceLoaded) {
  const s = signals ?? {};
  const ev = (/** @type {boolean} */ v) => (evidenceLoaded ? Boolean(v) : null);
  return [
    { label: s.jiraDone ? 'Jira: Done' : 'Jira: not done', met: Boolean(s.jiraDone) },
    { label: 'PR exists', met: ev(s.prExists) },
    { label: 'PR merged', met: ev(s.prMerged) },
    { label: 'Build succeeded', met: ev(s.buildSucceeded) },
    { label: 'Deployment exists', met: ev(s.deploymentExists) },
  ];
}

/** Relationship labels for a row, e.g. "is blocked by · Subtask". */
export function relationText(/** @type {any[]|undefined} */ relations) {
  return (relations ?? []).map((r) => r.label).filter(Boolean).join(' · ') || '—';
}

/**
 * Error copy per source + kind. Messages never include backend details.
 * @param {{ source?: string|null, errorKind?: string }} result
 * @returns {{ title: string, body: string, appearance: 'warning'|'error' }}
 */
export function errorCopy(result) {
  const where = result.source === 'JIRA' ? 'Jira' : result.source === 'TEAMWORK_GRAPH' ? 'Teamwork Graph' : 'Jira or Teamwork Graph';
  switch (result.errorKind) {
    case 'MISSING_SCOPE':
      return { title: 'RemedyTrail needs an updated permission', body: `${where} refused the request because the app has not been granted the required read permission on this site. A site admin must approve the latest version of RemedyTrail.`, appearance: 'warning' };
    case 'NOT_PERMITTED':
      return { title: 'Access denied', body: `${where} refused this request. You may not have permission to view this work or the related items.`, appearance: 'warning' };
    case 'NOT_FOUND':
      return { title: 'Work item not available', body: 'Jira could not return this work item. It may have been deleted, or you may not have permission to view it.', appearance: 'warning' };
    case 'UNAUTHENTICATED':
      return { title: 'Not signed in', body: `The request to ${where} was not authenticated. Reload the page and try again.`, appearance: 'warning' };
    case 'RATE_LIMITED':
      return { title: `${where} is busy`, body: 'Too many requests were made in a short time. Wait a minute, then try again.', appearance: 'warning' };
    case 'NO_CONTEXT':
      return { title: 'No work item context', body: 'RemedyTrail could not identify the current work item.', appearance: 'error' };
    case 'HTTP':
    case 'TRANSPORT':
      return { title: 'Temporary problem', body: `${where} did not respond as expected. This is usually temporary. Try again in a moment. Nothing was changed in Jira.`, appearance: 'error' };
    default:
      return { title: 'Could not load RemedyTrail', body: `Something went wrong while reading from ${where}. Nothing was changed in Jira.`, appearance: 'error' };
  }
}

/** A relationship label as read from the record's side, for 2-step paths: "Subtask", "relates to". */
const stepLabel = (/** @type {any} */ step) => (step.kind === 'SUBTASK' ? 'subtask' : step.kind === 'CHILD' ? 'child' : step.label);

/**
 * Where a record was found, e.g. "is blocked by" (direct) or "Via FIXTURE-10: subtask".
 * Direct records that were also reached through an incident say so ("also via FIXTURE-10").
 * @param {{ relations?: any[], paths?: any[][], discovery?: string }} row
 */
export function foundText(row) {
  const via = (row.paths ?? []).filter((p) => p.length === 2);
  const viaText = [...new Set(via.map((p) => `${p[1].fromKey ?? 'linked incident'}: ${stepLabel(p[1])}`))];
  if (row.discovery === 'LINKED_INCIDENT') return viaText.length > 0 ? `Via ${viaText.join('; ')}` : 'Via linked incident';
  const direct = relationText(row.relations);
  const alsoVia = [...new Set(via.map((p) => p[1].fromKey ?? 'linked incident'))];
  return alsoVia.length > 0 ? `${direct} · also via ${alsoVia.join(', ')}` : direct;
}

const FIELD_STATE_TEXT = {
  EMPTY: 'The Primary incident field on this review is empty.',
  INACCESSIBLE: 'The Primary incident field was not returned for this work item, so it may not be visible to you.',
  NOT_FOUND: 'No Primary incident field is visible on this site.',
  UNREADABLE: 'The Primary incident field has a value RemedyTrail could not interpret.',
  UNAVAILABLE: 'The Primary incident field could not be read from Jira.',
};

/** One line per explored / unexplored incident. */
function incidentLine(/** @type {any} */ i) {
  const name = i.key ?? 'Linked incident';
  if (i.state === 'NOT_EXPLORED_LIMIT') return `${name}: not explored (incident limit reached).`;
  if (i.state === 'UNAVAILABLE') {
    const why = i.errorKind === 'NOT_FOUND' || i.errorKind === 'NOT_PERMITTED' ? 'it may not exist or you may not have permission to view it'
      : i.errorKind === 'RATE_LIMITED' ? 'Jira is rate limiting requests' : 'Jira did not return it';
    return `${name}: related work could not be loaded (${why}). This is not the same as having no related work.`;
  }
  const s = i.stats ?? {};
  const found = (s.added ?? 0) + (s.alreadyRelated ?? 0);
  if (found === 0) return `${name}: no subtasks or configured relationships found.`;
  return `${name}: ${found} work item${found === 1 ? '' : 's'} found${s.alreadyRelated ? ` (${s.alreadyRelated} already directly related)` : ''}.`;
}

/**
 * Notice describing linked-incident discovery, or null when there is nothing to say.
 * Link-based incidents are always described as candidates, never as the primary incident.
 * @param {any} discovery trail.discovery
 * @returns {{ title: string, appearance: 'information'|'warning', lines: string[] } | null}
 */
export function discoveryNotice(discovery) {
  if (!discovery) return null;
  if (!discovery.applies) {
    if (!discovery.linkedIncidentCount) return null;
    return {
      title: 'Linked incident not explored',
      appearance: 'information',
      lines: [`This work item links to an incident, but RemedyTrail explores linked incidents only from these work types: ${discovery.rules.pirIssueTypes.join(', ')}.`],
    };
  }
  const incidents = discovery.incidents ?? [];
  const lines = incidents.map(incidentLine);
  if (discovery.basis === 'PRIMARY_INCIDENT_FIELD') {
    return { title: 'Primary incident', appearance: 'information', lines: [`From the Primary incident field: ${incidents.map((/** @type {any} */ i) => i.key ?? 'incident').join(', ')}.`, ...lines] };
  }
  const fieldText = FIELD_STATE_TEXT[/** @type {keyof typeof FIELD_STATE_TEXT} */ (discovery.primaryField?.state)] ?? '';
  if (discovery.basis === 'LINKED_CANDIDATE') {
    const names = incidents.map((/** @type {any} */ i) => `${i.key ?? 'an incident'} ("${i.relation?.label ?? 'linked'}")`).join(', ');
    return {
      title: 'Candidate incident, not confirmed as primary',
      appearance: 'information',
      lines: [
        [fieldText, `RemedyTrail found ${names} linked as an incident and included its related work. Treat it as a candidate, not as the authoritative primary incident.`].filter(Boolean).join(' '),
        ...lines,
      ],
    };
  }
  const ineligible = (discovery.ineligibleIncidentLinks ?? []).map((/** @type {any} */ i) => `${i.key ?? 'An incident'} is linked by "${i.labels.join('", "')}", which is not a configured incident relationship (${discovery.rules.incidentLinkTypes.join(', ')}), so its related work was not explored.`);
  return {
    title: 'No linked incident explored',
    appearance: 'information',
    lines: [[fieldText, ineligible.length === 0 ? 'No linked incident was found. Only directly related work is shown.' : ''].filter(Boolean).join(' '), ...ineligible].filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Corrective-action classification configuration (M1.3)
// ---------------------------------------------------------------------------

/** Active-list source → label shown next to the active work types. */
export const CLASSIFIER_SOURCE_LABEL = {
  DEFAULT: 'RemedyTrail defaults',
  CONFIGURED: 'Configured list',
  FALLBACK: 'RemedyTrail defaults (fallback)',
};

/** Why a supplied configuration was not used. Defaults are always the fallback. */
export const CLASSIFIER_FALLBACK_TEXT = {
  INVALID_CONFIG: 'The supplied classification configuration was not valid, so RemedyTrail defaults are active.',
  CONFIGURATION_UNAVAILABLE: 'Saved classification configuration could not be loaded, so RemedyTrail defaults are active.',
};

/**
 * Transparent view of the active corrective-action classification:
 * which work types count, where the list came from, and what happened if it could not be used.
 * `state` is DEFAULT (documented defaults), CONFIGURED (valid configured set) or FALLBACK
 * (supplied configuration invalid/unavailable -> defaults active). A fallback is never described
 * as saved or configured.
 * @param {any} classifier trail.classifier
 */
export function classifierInfo(classifier) {
  const c = classifier ?? {};
  const state = c.state === 'CONFIGURED' || c.state === 'FALLBACK' ? c.state : 'DEFAULT';
  return {
    state,
    sourceLabel: CLASSIFIER_SOURCE_LABEL[state],
    activeTypes: Array.isArray(c.actionIssueTypes) ? c.actionIssueTypes : [],
    sourceDescription: state === 'CONFIGURED'
      ? 'A configured list of corrective-action work types is active.'
      : 'The documented RemedyTrail default corrective-action work types are active.',
    fallbackNotice: state === 'FALLBACK'
      ? (CLASSIFIER_FALLBACK_TEXT[c.fallbackReason] ?? 'The classification configuration could not be used, so RemedyTrail defaults are active.')
      : null,
    warnings: Array.isArray(c.warnings) ? c.warnings : [],
    note: 'A related work item is counted as a corrective-action candidate only when its work type matches one of the active work types (case-insensitive). Subtasks are not counted automatically: a subtask counts only when its work type is in the list. Every other related item is listed as unclassified related work and is not counted.',
  };
}

/**
 * Why a related item is not counted as a corrective-action candidate.
 * @param {{ issueType?: string|null }} row
 * @param {any} classifier trail.classifier
 */
export function unclassifiedReason(row, classifier) {
  const type = row?.issueType;
  if (!type) return 'Not counted: its work type is unknown or was not returned by Jira.';
  return `Not counted: work type "${type}" is not in the active list.`;
}

// ---------------------------------------------------------------------------
// Remediation flow and health (M1.4 UX refinements; frontend-only, no new data)
// ---------------------------------------------------------------------------

/**
 * The one-line story of the panel: opened work item -> incident explored (PIRs only) -> counts.
 * Segments carry an optional Jira issue key so the panel can link it. Derived only from data
 * already in the trail view model; nothing is invented.
 * @param {any} trail the getTrail result
 * @returns {{ segments: { label: string, key: string|null }[] } | null}
 */
export function flowView(trail) {
  const incRaw = trail?.incident;
  const ovRaw = trail?.overview;
  if (!incRaw && !ovRaw) return null;
  const inc = incRaw ?? {};
  const ov = ovRaw ?? {};
  const disc = trail?.discovery;
  const isReview = Boolean(disc?.applies);
  /** @type {{ label: string, key: string|null }[]} */
  const segments = [{ label: isReview ? 'This review' : 'This incident', key: inc.key ?? null }];
  if (isReview) {
    const incidents = (disc.incidents ?? []).map((/** @type {any} */ i) => i.key).filter(Boolean);
    if (incidents.length > 0) {
      const primary = disc.basis === 'PRIMARY_INCIDENT_FIELD';
      segments.push({ label: `${primary ? 'primary' : 'candidate'} incident${incidents.length === 1 ? '' : 's'}`, key: incidents.join(', ') });
    }
  }
  const num = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const parts = [`${num(ov.relatedCount)} related work item${num(ov.relatedCount) === 1 ? '' : 's'}`];
  parts.push(`${num(ov.actionCount)} corrective-action candidate${num(ov.actionCount) === 1 ? '' : 's'}`);
  if (num(ov.openCount) > 0) parts.push(`${num(ov.openCount)} open`);
  if (num(ov.overdueCount) > 0) parts.push(`${num(ov.overdueCount)} overdue`);
  segments.push({ label: parts.join(' · '), key: null });
  return { segments };
}

/**
 * One-glance remediation health from the overview counts. Reports Jira and due-date facts only;
 * it never claims the incident cause was fixed or remediated.
 * @param {any} overview trail.overview
 * @returns {{ label: string, appearance: LozengeAppearance, isBold: boolean }}
 */
export function remediationHealth(overview) {
  const num = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const overdue = num(overview?.overdueCount);
  const open = num(overview?.openCount);
  const total = num(overview?.actionCount);
  if (overdue > 0) return { label: `${overdue} overdue`, appearance: 'moved', isBold: true };
  if (open > 0) return { label: `${open} open of ${total}`, appearance: 'inprogress', isBold: false };
  if (total > 0) return { label: 'All candidates done in Jira', appearance: 'success', isBold: false };
  return { label: 'No candidates', appearance: 'default', isBold: false };
}

// ---------------------------------------------------------------------------
// Evidence coverage (M1.5). Contract: docs/EVIDENCE_MODEL.md.
// Every line comes from the backend `coverage` record. Unknown is never shown as absent, and
// verification is always "Not established".
// ---------------------------------------------------------------------------

/** What RemedyTrail does not read, so its absence is never implied. */
export const COVERAGE_SCOPE_NOTE = 'RemedyTrail does not read descriptions, comments, work-log entries, transition history or linked pages, so nothing here implies they are missing.';

export const VERIFICATION_NOTE = 'RemedyTrail does not establish that this work resolved the incident cause.';

/** "2h 30m", "45m", "<1m". */
export function fmtDuration(/** @type {number|null|undefined} */ seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h === 0 && m === 0) return '<1m';
  return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ');
}

/** Coverage state → Lozenge appearance. Positive evidence is informational (blue), never "success". @type {Record<string, LozengeAppearance>} */
const COVERAGE_APPEARANCE = { AVAILABLE: 'inprogress', ABSENT: 'default', UNAVAILABLE: 'moved', NOT_RETRIEVED: 'moved', LIMITED: 'moved', NOT_CHECKED: 'default' };

const NOT_RETRIEVED_NOTE = 'Full details for this work item could not be loaded. This is not the same as none.';

/**
 * One line per evidence category for a work item.
 * @param {any} coverage row.coverage from the resolver
 * @returns {{ key: string, label: string, value: string, appearance: LozengeAppearance, note: string|null }[]}
 */
export function coverageLines(coverage) {
  const c = coverage ?? {};
  const wf = c.workflow ?? {};
  const att = c.attachments ?? { state: 'NOT_RETRIEVED' };
  const time = c.timeSpent ?? { state: 'NOT_RETRIEVED' };
  const dev = c.development ?? { state: 'NOT_CHECKED' };
  const res = wf.resolution ?? { state: 'NOT_RETRIEVED' };
  const appearance = (/** @type {string} */ s) => COVERAGE_APPEARANCE[s] ?? 'default';

  const workflowValue = wf.done ? 'Done in Jira' : `Not done${wf.status ? ` (${wf.status})` : ''}`;
  const lines = [{
    key: 'workflow',
    label: 'Workflow',
    value: res.state === 'AVAILABLE' && res.name ? `${workflowValue} · Resolution: ${res.name}` : workflowValue,
    appearance: /** @type {LozengeAppearance} */ ('default'),
    note: wf.done && res.state === 'AVAILABLE' ? 'Resolution shown as recorded in Jira; RemedyTrail does not interpret it.' : null,
  }];

  const n = typeof att.count === 'number' ? att.count : 0;
  const names = (Array.isArray(att.items) ? att.items : []).map((/** @type {any} */ i) => i.name).filter(Boolean);
  const more = typeof att.hiddenCount === 'number' && att.hiddenCount > 0 ? ` (+${att.hiddenCount} more)` : '';
  lines.push({
    key: 'attachments',
    label: 'Attachments',
    appearance: appearance(att.state),
    ...({
      AVAILABLE: { value: `${n} attached`, note: `Possible deliverable, not confirmed as the requested one${names.length ? `: ${names.join(', ')}${more}` : ''}.` },
      ABSENT: { value: 'None attached', note: null },
      UNAVAILABLE: { value: 'Could not check', note: 'Jira did not return attachment information. Attachments may be disabled or not visible to you. This is not the same as none.' },
    }[/** @type {'AVAILABLE'|'ABSENT'|'UNAVAILABLE'} */ (att.state)] ?? { value: 'Not retrieved', note: NOT_RETRIEVED_NOTE }),
  });

  lines.push({
    key: 'time',
    label: 'Time logged',
    appearance: appearance(time.state),
    ...({
      AVAILABLE: { value: fmtDuration(time.seconds), note: null },
      ABSENT: { value: 'None logged', note: null },
      UNAVAILABLE: { value: 'Unavailable', note: 'Time tracking information unavailable. It may be disabled or hidden for this project.' },
    }[/** @type {'AVAILABLE'|'ABSENT'|'UNAVAILABLE'} */ (time.state)] ?? { value: 'Not retrieved', note: NOT_RETRIEVED_NOTE }),
  });

  const dn = typeof dev.count === 'number' ? dev.count : 0;
  lines.push({
    key: 'development',
    label: 'Development',
    appearance: appearance(dev.state),
    ...({
      AVAILABLE: { value: `${dn} artifact${dn === 1 ? '' : 's'} returned`, note: null },
      ABSENT: { value: 'None returned', note: 'No matching development artifact was returned.' },
      UNAVAILABLE: { value: 'Could not load', note: 'Development evidence could not be loaded. This is not the same as none.' },
      LIMITED: { value: 'Not checked', note: 'Development evidence was not checked because the per-load limit was reached.' },
    }[/** @type {'AVAILABLE'|'ABSENT'|'UNAVAILABLE'|'LIMITED'} */ (dev.state)] ?? { value: 'Not checked', note: 'Development evidence was not checked.' }),
  });

  lines.push({ key: 'verification', label: 'Verification', value: 'Not established', appearance: 'default', note: VERIFICATION_NOTE });
  return lines;
}

/**
 * Plain-language gaps worth following up, for done work only. Read-only guidance: RemedyTrail
 * never edits, comments on or transitions work items. Unknown states never produce an absence claim.
 * @param {any} coverage
 * @returns {string[]}
 */
export function coverageGaps(coverage) {
  const c = coverage ?? {};
  if (!c.workflow?.done) return [];
  const att = c.attachments?.state;
  const time = c.timeSpent?.state;
  const dev = c.development?.state;
  if (att === 'ABSENT' && time === 'ABSENT' && dev === 'ABSENT') {
    return ['Done in Jira, but no attachment, logged time or development artifact was returned. Only the workflow status records completion.'];
  }
  if (att === 'ABSENT') return ['Done in Jira, but no attachment was found. If a deliverable was requested, confirm it with the assignee.'];
  if (att === 'UNAVAILABLE' || att === 'NOT_RETRIEVED') return ['Done in Jira; attachments could not be checked.'];
  return [];
}

/**
 * Compact one-line coverage for table cells, e.g. "Attachments: 1 · Time: 2h · Development: none returned".
 * @param {any} coverage
 */
export function coverageSummary(coverage) {
  const lines = coverageLines(coverage);
  const short = { attachments: 'Attachments', time: 'Time', development: 'Development' };
  return lines
    .filter((l) => l.key in short)
    // "3 attached" -> "3"; every other value keeps its words, lower-cased ("none attached", "could not check").
    .map((l) => `${short[/** @type {keyof typeof short} */ (l.key)]}: ${/^\d+ attached$/.test(l.value) ? l.value.replace(' attached', '') : l.value.charAt(0).toLowerCase() + l.value.slice(1)}`)
    .join(' · ');
}

/**
 * True when an action has nothing to show beyond "not done, nothing returned": every category was
 * actually checked and came back empty. Unknown states are never folded into this quiet summary.
 * @param {any} action
 */
export function isQuietAction(action) {
  const c = action?.coverage ?? {};
  return !c.workflow?.done
    && c.development?.state === 'ABSENT'
    && c.attachments?.state === 'ABSENT'
    && c.timeSpent?.state === 'ABSENT';
}

// ---------------------------------------------------------------------------
// Post-incident review completeness (M1.2)
// ---------------------------------------------------------------------------

/** Shown under the completeness checklist. Documentation completeness is not proof of remediation. */
export const COMPLETENESS_CAVEAT = 'Documentation completeness does not show that the incident cause was remediated in production.';

/** @typedef {'default'|'success'|'removed'|'moved'|'inprogress'|'new'} LozengeAppearance */

/** Per-field state → label + Lozenge appearance (classic appearances only). @type {Record<string, { label: string, appearance: LozengeAppearance }>} */
export const COMPLETENESS_STATE_UI = {
  DOCUMENTED: { label: 'Complete', appearance: 'success' },
  EMPTY: { label: 'Missing', appearance: 'moved' },
  NOT_CONFIGURED: { label: 'Not configured', appearance: 'default' },
  INACCESSIBLE: { label: 'Not accessible', appearance: 'default' },
  UNAVAILABLE: { label: 'Unavailable', appearance: 'default' },
  UNREADABLE: { label: 'Not recognised', appearance: 'default' },
};

/** Review-health state (documentation only) → label + Lozenge appearance. @type {Record<string, { label: string, appearance: LozengeAppearance }>} */
export const COMPLETENESS_HEALTH_UI = {
  COMPLETE: { label: 'Documentation complete', appearance: 'success' },
  NEEDS_ATTENTION: { label: 'Needs attention', appearance: 'moved' },
  UNVERIFIED: { label: 'Could not fully verify', appearance: 'default' },
};

const NO_WORKAROUND = /^(none|n\/?a|no workaround|not applicable)[.!]?$/i;

/**
 * Display view of one completeness field: status label, value text and a short explanation.
 * An explicitly empty field reads "Not documented"; a field that could not be read or seen is
 * never described as empty, and a linked candidate incident is never shown as the Primary incident.
 * @param {any} field one entry of trail.completeness.fields
 * @returns {{ label: string, statusLabel: string, appearance: LozengeAppearance, valueText: string, explanation: string|null }}
 */
export function completenessFieldView(field) {
  const ui = COMPLETENESS_STATE_UI[/** @type {keyof typeof COMPLETENESS_STATE_UI} */ (field.state)] ?? { label: 'Unknown', appearance: 'default' };
  /** @type {{ label: string, statusLabel: string, appearance: LozengeAppearance, valueText: string, explanation: string|null }} */
  const base = { label: field.label, statusLabel: ui.label, appearance: ui.appearance, valueText: '', explanation: null };
  switch (field.state) {
    case 'DOCUMENTED':
      return {
        ...base,
        valueText: field.value ?? '',
        explanation: field.key === 'workaround' && NO_WORKAROUND.test(String(field.value ?? '').trim()) ? 'Recorded as having no workaround.' : null,
      };
    case 'EMPTY': {
      const candidates = field.candidates ?? [];
      /** @type {string|null} */
      let explanation = null;
      if (field.key === 'primaryIncident' && candidates.length > 0) {
        const names = candidates.map((/** @type {any} */ c) => `${c.key ?? 'a linked incident'}${c.label ? ` ("${c.label}")` : ''}`).join(', ');
        explanation = `${names} ${candidates.length === 1 ? 'is' : 'are'} linked as a candidate incident${candidates.length === 1 ? '' : 's'}, not selected in the Primary incident field.`;
      }
      return { ...base, valueText: 'Not documented', explanation };
    }
    case 'NOT_CONFIGURED':
      return { ...base, valueText: 'Field not configured on this site', explanation: 'No field with this name is visible in Jira, so it cannot be checked.' };
    case 'INACCESSIBLE':
      return { ...base, valueText: 'Not accessible', explanation: 'The field was not returned for this work item, so it may not be visible to you. This is not the same as empty.' };
    case 'UNAVAILABLE':
      return { ...base, valueText: 'Unavailable', explanation: 'The field could not be read from Jira. This is not the same as empty.' };
    case 'UNREADABLE':
      return { ...base, valueText: 'Value could not be interpreted', explanation: 'Jira returned a value in a format RemedyTrail does not recognise.' };
    default:
      return { ...base, valueText: 'Unknown' };
  }
}

/**
 * Review-health view: label, appearance and explanation. Health comes from documentation only;
 * the Jira workflow status is reported separately and never changes the health state.
 * @param {any} completeness trail.completeness
 * @returns {{ label: string, appearance: LozengeAppearance, explanation: string }}
 */
export function completenessHealthView(completeness) {
  const fields = completeness.fields ?? [];
  const labelsOf = (/** @type {string[]} */ keys) => fields.filter((/** @type {any} */ f) => keys.includes(f.key)).map((/** @type {any} */ f) => f.label);
  const missing = labelsOf(completeness.missing ?? []);
  const unverified = labelsOf(completeness.unverified ?? []);
  if (completeness.health === 'COMPLETE') {
    if (completeness.workflowOpen) {
      return {
        label: 'Documentation complete, workflow still open',
        appearance: 'inprogress',
        explanation: 'All four review fields are documented, but Jira still shows this review as open.',
      };
    }
    return { ...COMPLETENESS_HEALTH_UI.COMPLETE, explanation: 'All four review fields are documented.' };
  }
  if (completeness.health === 'NEEDS_ATTENTION') {
    const parts = [`Not documented: ${missing.join(', ')}.`];
    parts.push(completeness.workflowOpen
      ? 'Jira still shows this review as open.'
      : 'Jira shows this review as done, but its documentation is incomplete.');
    if (unverified.length > 0) parts.push(`Could not verify: ${unverified.join(', ')}.`);
    return { ...COMPLETENESS_HEALTH_UI.NEEDS_ATTENTION, explanation: parts.join(' ') };
  }
  const parts = [];
  if (unverified.length > 0) parts.push(`Could not verify: ${unverified.join(', ')}.`);
  parts.push('No field is known to be missing, but completeness could not be confirmed.');
  return { ...COMPLETENESS_HEALTH_UI.UNVERIFIED, explanation: parts.join(' ') };
}
