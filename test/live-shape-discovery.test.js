// Regression tests built on the EXACT issue-link shape returned live for SECOPS-157 (link id 50234,
// type "Problem/Incident", inwardIssue SECOPS-151 / id 50067, work type "Security Incident").
//
// Only that link object is real. Everything else here is SYNTHETIC and labelled as such:
// SECOPS-157's numeric id, its work type, SECOPS-151's subtasks (FIXTURE-1511..1515), statuses and
// field values. These tests prove handling logic for the real shape; they are not live proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { buildTrail } from '../src/backend/trail.js';
import { DEFAULT_DISCOVERY_CONFIG, findIncidentCandidates } from '../src/backend/discovery.js';
import { collectDirectRelations } from '../src/backend/relations.js';
import { completenessFieldView, completenessHealthView, discoveryNotice, foundText } from '../src/frontend/present.js';
import { CLOUD_ID, fakeTransport } from './fixtures/synthetic-graph.js';
import { PIR_FIELDS, PIR_FIELD_IDS, PRIMARY_FIELD, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-18T10:00:00Z');

/** REAL: the link object captured from GET /rest/api/3/issue/SECOPS-157 (verbatim). */
const LIVE_LINK = Object.freeze({
  id: '50234',
  type: { id: '10006', name: 'Problem/Incident', inward: 'is caused by', outward: 'causes' },
  inwardIssue: { id: '50067', key: 'SECOPS-151', fields: { issuetype: { name: 'Security Incident' } } },
});

const PIR_ID = '90157'; // SYNTHETIC: SECOPS-157's real numeric id was not captured.
const st = (/** @type {string} */ name, /** @type {string} */ key) => ({ name, statusCategory: { key } });
/** @param {any[]} issuelinks @param {string} [type] SYNTHETIC work type for SECOPS-157 */
const pir = (issuelinks, type = 'Post-incident review') => ({
  id: PIR_ID, key: 'SECOPS-157',
  fields: { summary: 'PIR (synthetic summary)', issuetype: { name: type }, status: st('In Progress', 'indeterminate'), issuelinks, subtasks: [] },
});

/** SYNTHETIC: five subtasks of SECOPS-151 (keys are placeholders, not the real subtask keys). */
const SUBTASKS = [1, 2, 3, 4, 5].map((n) => ({
  id: String(50070 + n), key: `FIXTURE-151${n}`,
  fields: { summary: `Synthetic subtask ${n}`, issuetype: { name: 'Subtask', subtask: true }, status: st('To Do', 'new'), parent: { id: '50067', key: 'SECOPS-151' } },
}));

/** SECOPS-151 as fetched during the hop. The back-link to SECOPS-157 mirrors the live link (cycle). */
const SECOPS_151 = {
  id: '50067', key: 'SECOPS-151',
  fields: {
    summary: 'Security incident (synthetic summary)', issuetype: { name: 'Security Incident' }, status: st('Resolved', 'done'),
    issuelinks: [{ id: '50234', type: LIVE_LINK.type, outwardIssue: { id: PIR_ID, key: 'SECOPS-157', fields: { issuetype: { name: 'Post-incident review' } } } }],
    subtasks: SUBTASKS.map(({ id, key, fields }) => ({ id, key, fields: { summary: fields.summary, issuetype: fields.issuetype, status: fields.status } })),
  },
};

/** Search returning full details for whichever of our ids the JQL names. */
const DETAILS = [SECOPS_151, ...SUBTASKS].map((i) => ({ ...i, fields: { ...i.fields, assignee: null, duedate: null, created: '2026-12-01T00:00:00.000+0000' } }));
const search = (/** @type {any} */ body) => {
  const ids = new Set((/id in \(([\d,]+)\)/.exec(body.jql)?.[1] ?? '').split(','));
  return { status: 200, body: { issues: DETAILS.filter((i) => ids.has(i.id)), isLast: true } };
};

/**
 * @param {any} issue
 * @param {Parameters<typeof fakeJiraTransport>[0]} [opts]
 * @param {Partial<import('../src/backend/discovery.js').DiscoveryConfig>} [config]
 */
async function run(issue, opts = {}, config = {}) {
  const j = fakeJiraTransport({ issue, issues: { '50067': SECOPS_151, 'SECOPS-151': SECOPS_151 }, search, ...opts });
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(fakeTransport().transport) };
  const t = /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId: PIR_ID, now: NOW, discoveryConfig: { ...DEFAULT_DISCOVERY_CONFIG, ...config } }));
  const hops = j.calls.filter((c) => c.kind === 'getIssue' && c.fields.includes('issuelinks')).slice(1).map((c) => c.issueId);
  return { t, calls: j.calls, hops };
}
const rows = (/** @type {any} */ t) => [...t.actions, ...t.related];
const subtaskRows = (/** @type {any} */ t) => rows(t).filter((r) => /^FIXTURE-151\d$/.test(r.key));

test('real shape: Problem/Incident inward Security Incident makes SECOPS-151 the candidate incident', () => {
  const related = collectDirectRelations(pir([LIVE_LINK]));
  const rel = related.get('50067')?.relations;
  // Direction preserved from SECOPS-157's point of view.
  assert.deepEqual(rel, [{ kind: 'LINK', label: 'is caused by', linkType: 'Problem/Incident', direction: 'INWARD' }]);
  const { eligible, ineligible } = findIncidentCandidates(related);
  assert.deepEqual(eligible.map((e) => e.entry.item.key), ['SECOPS-151']);
  assert.deepEqual(ineligible, []);
});

test('real shape, field empty: SECOPS-151 is a labelled candidate and its five subtasks are discovered (not actions)', async () => {
  const { t, hops } = await run(pir([LIVE_LINK]), { fields: [PRIMARY_FIELD], primaryIncidentValue: null });
  assert.equal(t.discovery.primaryField.state, 'EMPTY');
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.deepEqual(hops, ['50067']); // exactly one hop, from the candidate only
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => [i.key, i.state, i.relation.label]), [['SECOPS-151', 'EXPLORED', 'is caused by']]);
  assert.deepEqual(t.discovery.incidents[0].stats, { added: 5, alreadyRelated: 0, skippedByRule: 0, skippedCycle: 1, limited: 0 });

  const subs = subtaskRows(t);
  assert.equal(subs.length, 5);
  // Subtasks are NOT corrective actions just because they were discovered.
  assert.deepEqual(t.actions, []);
  assert.ok(subs.every((r) => r.discovery === 'LINKED_INCIDENT' && r.detailsLoaded));
  assert.equal(t.overview.directCount, 1);
  assert.equal(t.overview.discoveredCount, 5);
  assert.ok(!rows(t).some((r) => r.key === 'SECOPS-157'), 'the PIR never lists itself (cycle)');

  const n = discoveryNotice(t.discovery);
  assert.equal(n?.title, 'Candidate incident, not confirmed as primary');
  assert.match(n?.lines[0] ?? '', /^The Primary incident field on this review is empty\. RemedyTrail found SECOPS-151 \("is caused by"\) linked as an incident .*a candidate, not as the authoritative primary incident\.$/);
  assert.equal(n?.lines[1], 'SECOPS-151: 5 work items found.');
});

test('real shape, field unavailable or absent: still a candidate, with the field state stated', async () => {
  const down = await run(pir([LIVE_LINK]), { override: (req) => (req.kind === 'fields' ? { status: 503, body: null } : null) });
  assert.equal(down.t.discovery.primaryField.state, 'UNAVAILABLE');
  assert.equal(down.t.discovery.basis, 'LINKED_CANDIDATE');
  assert.match(discoveryNotice(down.t.discovery)?.lines[0] ?? '', /^The Primary incident field could not be read from Jira\. .*candidate/);
  assert.equal(subtaskRows(down.t).length, 5);

  const absent = await run(pir([LIVE_LINK]));
  assert.equal(absent.t.discovery.primaryField.state, 'NOT_FOUND');
  assert.equal(absent.t.discovery.basis, 'LINKED_CANDIDATE');
});

test('real shape, field populated: SECOPS-151 is the authoritative primary incident (no candidate wording)', async () => {
  const { t, hops } = await run(pir([LIVE_LINK]), { fields: [PRIMARY_FIELD], primaryIncidentValue: { id: '50067', key: 'SECOPS-151' } });
  assert.equal(t.discovery.primaryField.state, 'PRESENT');
  assert.equal(t.discovery.basis, 'PRIMARY_INCIDENT_FIELD');
  assert.deepEqual(hops, ['50067']);
  assert.equal(subtaskRows(t).length, 5);
  const n = discoveryNotice(t.discovery);
  assert.equal(n?.title, 'Primary incident');
  assert.ok(!JSON.stringify(n).toLowerCase().includes('candidate'));
});

test('provenance: each subtask records SECOPS-157 -is caused by-> SECOPS-151 -subtask-> item', async () => {
  const { t } = await run(pir([LIVE_LINK]));
  const sub = subtaskRows(t).find((r) => r.key === 'FIXTURE-1511');
  assert.deepEqual(sub.relations, []);
  assert.deepEqual(sub.paths, [[
    { fromId: PIR_ID, fromKey: 'SECOPS-157', kind: 'LINK', label: 'is caused by', linkType: 'Problem/Incident', direction: 'INWARD' },
    { fromId: '50067', fromKey: 'SECOPS-151', kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null },
  ]]);
  assert.equal(foundText(sub), 'Via SECOPS-151: subtask');
  assert.equal(foundText(rows(t).find((r) => r.key === 'SECOPS-151')), 'is caused by');
});

test('reverse direction ("SECOPS-157 causes SECOPS-151") is not an incident relationship', async () => {
  const reversed = { id: LIVE_LINK.id, type: LIVE_LINK.type, outwardIssue: LIVE_LINK.inwardIssue };
  const { t, hops } = await run(pir([reversed]));
  assert.deepEqual(hops, []);
  assert.equal(t.discovery.basis, null);
  assert.deepEqual(t.discovery.ineligibleIncidentLinks, [{ id: '50067', key: 'SECOPS-151', labels: ['causes'] }]);
  assert.ok(discoveryNotice(t.discovery)?.lines.some((l) => /SECOPS-151 is linked by "causes", which is not a configured incident relationship/.test(l)));
  assert.equal(subtaskRows(t).length, 0);
});

test('wrong link type to a Security Incident is not followed', async () => {
  const blocks = { ...LIVE_LINK, type: { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' } };
  const { t, hops } = await run(pir([blocks]));
  assert.deepEqual(hops, []);
  assert.deepEqual(t.discovery.ineligibleIncidentLinks.map((/** @type {any} */ i) => i.labels), [['is blocked by']]);
});

test('wrong work type: Problem/Incident inward to a non-incident type is not a candidate', async () => {
  const task = { ...LIVE_LINK, inwardIssue: { ...LIVE_LINK.inwardIssue, fields: { issuetype: { name: 'Task' } } } };
  const { t, hops } = await run(pir([task]));
  assert.deepEqual(hops, []);
  assert.equal(t.discovery.basis, null);
  assert.deepEqual(t.discovery.ineligibleIncidentLinks, []);
  assert.deepEqual(discoveryNotice(t.discovery)?.lines, ['No Primary incident field is visible on this site. No linked incident was found. Only directly related work is shown.']);
});

test('incident types stay configurable: "Incident" is still a default, and a config without "Security Incident" excludes SECOPS-151', async () => {
  assert.ok(DEFAULT_DISCOVERY_CONFIG.incidentIssueTypes.includes('Incident'));
  assert.ok(DEFAULT_DISCOVERY_CONFIG.incidentIssueTypes.includes('Security Incident'));
  const { hops } = await run(pir([LIVE_LINK]), {}, { incidentIssueTypes: ['Incident'] });
  assert.deepEqual(hops, []);
  // Rules are matched by link type name + direction, never by the site-specific id 10006.
  assert.ok(DEFAULT_DISCOVERY_CONFIG.incidentLinkRules.every((r) => !('id' in r)));
  const renamedId = { ...LIVE_LINK, type: { ...LIVE_LINK.type, id: '99999' } };
  assert.deepEqual((await run(pir([renamedId]))).hops, ['50067']);
});

test('duplicate discovery paths: one row per issue, every path kept', async () => {
  // SYNTHETIC extra: SECOPS-157 also "relates to" one of SECOPS-151's subtasks, and SECOPS-151 lists that
  // subtask both as a subtask and through a Relates link.
  const sub1 = SUBTASKS[0];
  const brief = { id: sub1.id, key: sub1.key, fields: { issuetype: sub1.fields.issuetype } };
  const relates = { name: 'Relates', inward: 'relates to', outward: 'relates to' };
  const incident = { ...SECOPS_151, fields: { ...SECOPS_151.fields, issuelinks: [...SECOPS_151.fields.issuelinks, { type: relates, outwardIssue: brief }] } };
  const { t } = await run(pir([LIVE_LINK, { type: relates, outwardIssue: brief }]), { issues: { '50067': incident } });
  const matches = rows(t).filter((r) => r.id === sub1.id);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].discovery, 'DIRECT');
  assert.deepEqual(matches[0].paths.map((/** @type {any[]} */ p) => p.map((s) => s.kind).join('>')).sort(), ['LINK', 'LINK>LINK', 'LINK>SUBTASK']);
  assert.equal(foundText(matches[0]), 'relates to · also via SECOPS-151');
  assert.equal(subtaskRows(t).length, 5);
  assert.equal(new Set(rows(t).map((r) => r.id)).size, rows(t).length);
});

test('M1.1.1 live work type "[System] Post-incident review": SECOPS-151 is the candidate, its five subtasks are discovered, one hop only', async () => {
  // SYNTHETIC work-type string matching what Jira displays live on SECOPS-157.
  const { t, hops, calls } = await run(pir([LIVE_LINK], '[System] Post-incident review'));
  assert.equal(t.discovery.applies, true);
  // Original work-type name is preserved for display, not canonicalised.
  assert.equal(t.incident.issueType, '[System] Post-incident review');
  assert.equal(t.discovery.basis, 'LINKED_CANDIDATE');
  assert.deepEqual(t.discovery.incidents.map((/** @type {any} */ i) => [i.key, i.state, i.relation.linkType, i.relation.label, i.relation.direction]), [
    ['SECOPS-151', 'EXPLORED', 'Problem/Incident', 'is caused by', 'INWARD'],
  ]);
  // Exactly one extra hop: only SECOPS-151 is fetched, nothing beyond it.
  assert.deepEqual(hops, ['50067']);
  assert.ok(calls.filter((c) => c.kind === 'getIssue').every((c) => c.issueId === PIR_ID || c.issueId === '50067'));

  // SECOPS-152..156 (synthetic placeholders FIXTURE-1511..1515) are discovered with provenance.
  const subs = subtaskRows(t);
  assert.equal(subs.length, 5);
  assert.ok(subs.every((r) => r.discovery === 'LINKED_INCIDENT'));
  assert.ok(subs.every((r) => r.paths.length === 1 && r.paths[0].length === 2));
  assert.equal(foundText(subs.find((r) => r.key === 'FIXTURE-1511')), 'Via SECOPS-151: subtask');
  assert.equal(foundText(rows(t).find((r) => r.key === 'SECOPS-151')), 'is caused by');

  // Subtasks are not automatically corrective actions.
  assert.deepEqual(t.actions, []);
  assert.equal(t.overview.discoveredCount, 5);
  assert.ok(!rows(t).some((r) => r.key === 'SECOPS-157'), 'the PIR never lists itself');

  // Discovery provenance notice is shown (candidate wording, not the "only from these work types" hint).
  const n = discoveryNotice(t.discovery);
  assert.equal(n?.title, 'Candidate incident, not confirmed as primary');
  assert.equal(n?.lines[1], 'SECOPS-151: 5 work items found.');
});

test('M1.2 SECOPS-157 shape: [System] Post-incident review, status Open, four empty fields, candidate SECOPS-151', async () => {
  // SYNTHETIC field values matching what the live PIR screen shows: all four fields empty.
  const emptyFields = { [PIR_FIELD_IDS.investigationReason]: null, [PIR_FIELD_IDS.rootCause]: null, [PIR_FIELD_IDS.workaround]: null, [PIR_FIELD_IDS.primaryIncident]: null };
  const { t, hops } = await run(pir([LIVE_LINK], '[System] Post-incident review'), { fields: PIR_FIELDS, fieldValues: emptyFields });
  // M1.1.1 discovery is preserved.
  assert.equal(t.discovery.applies, true);
  assert.deepEqual(hops, ['50067']);
  assert.equal(subtaskRows(t).length, 5);
  // Completeness: every field explicitly empty -> Needs attention, independent of the open workflow status.
  assert.equal(t.completeness.applies, true);
  assert.equal(t.completeness.health, 'NEEDS_ATTENTION');
  assert.equal(t.completeness.workflowOpen, true);
  assert.deepEqual(t.completeness.missing, ['investigationReason', 'rootCause', 'workaround', 'primaryIncident']);
  for (const f of t.completeness.fields) {
    assert.equal(f.state, 'EMPTY');
    assert.equal(f.value, null);
    assert.equal(completenessFieldView(f).valueText, 'Not documented');
  }
  // The linked candidate is never presented as the authoritative Primary incident selection.
  assert.deepEqual(t.completeness.candidateIncidents, [{ key: 'SECOPS-151', label: 'is caused by' }]);
  assert.equal(completenessFieldView(t.completeness.fields[3]).explanation, 'SECOPS-151 ("is caused by") is linked as a candidate incident, not selected in the Primary incident field.');
  const health = completenessHealthView(t.completeness);
  assert.equal(health.label, 'Needs attention');
  assert.match(health.explanation, /Not documented: Investigation reason, Root cause, Workaround, Primary incident\./);
  assert.match(health.explanation, /Jira still shows this review as open\./);
});
