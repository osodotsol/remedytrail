// M1.4 UX refinement tests: the remediation flow line and health summary are pure views of the
// existing trail view model — no new data, no invented values, no false completion claims.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { buildTrail } from '../src/backend/trail.js';
import { flowView, remediationHealth } from '../src/frontend/present.js';
import { CLOUD_ID, fakeTransport } from './fixtures/synthetic-graph.js';
import { INCIDENT, PIR, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-18T10:00:00Z');

async function trailFor(issue, issueId) {
  const j = fakeJiraTransport({ issue });
  const g = fakeTransport();
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  return /** @type {any} */ (await buildTrail(clients, { cloudId: CLOUD_ID, issueId, now: NOW }));
}
const seg = (/** @type {any} */ flow) => flow.segments.map((/** @type {any} */ s) => `${s.label}${s.key ? ` ${s.key}` : ''}`);

// --- flow line ---------------------------------------------------------------------------

test('flow line for a normal incident: this incident -> counts', async () => {
  const t = await trailFor(INCIDENT, '1000');
  const flow = flowView(t);
  assert.ok(flow, 'flow is returned for a trail');
  assert.deepEqual(seg(flow), ['This incident FIXTURE-0', '5 related work items · 4 corrective-action candidates · 3 open · 1 overdue']);
  assert.equal(flow.segments[0].key, 'FIXTURE-0'); // linkable
  assert.equal(flow.segments[1].key, null);
});

test('flow line for a PIR with a candidate incident: review -> candidate incident -> counts', async () => {
  const t = await trailFor(PIR, '5000');
  assert.deepEqual(seg(flowView(t)), ['This review FIXTURE-50', 'candidate incident FIXTURE-0', '5 related work items · 2 corrective-action candidates · 1 open']);
});

test('flow line for a PIR with the authoritative primary incident field: says primary, not candidate', async () => {
  const t = await trailFor(PIR, '5000');
  // Simulate the PRIMARY_INCIDENT_FIELD basis shape (values verified by other suites).
  const t2 = { ...t, discovery: { ...t.discovery, basis: 'PRIMARY_INCIDENT_FIELD' } };
  assert.match(seg(flowView(t2))[1], /^primary incident FIXTURE-0$/);
});

test('flow line: no incident explored, no open/overdue, pluralisation, and defensive guards', () => {
  const base = { incident: { key: 'A-1' }, overview: { relatedCount: 1, actionCount: 1, openCount: 0, overdueCount: 0 }, discovery: { applies: true, basis: null, incidents: [] } };
  assert.deepEqual(seg(flowView(base)), ['This review A-1', '1 related work item · 1 corrective-action candidate']);
  // Non-PIR with no candidates still states it plainly.
  assert.deepEqual(seg(flowView({ incident: { key: 'A-2' }, overview: { relatedCount: 2, actionCount: 0, openCount: 0, overdueCount: 0 }, discovery: { applies: false } })), ['This incident A-2', '2 related work items · 0 corrective-action candidates']);
  // Missing key / missing incident are handled without throwing.
  assert.deepEqual(seg(flowView({ incident: {}, overview: { relatedCount: 0, actionCount: 0 }, discovery: { applies: false } })), ['This incident', '0 related work items · 0 corrective-action candidates']);
  assert.equal(flowView(null), null);
  assert.equal(flowView({}), null);
  // Multiple explored incidents are plural and all named.
  const multi = { incident: { key: 'A-1' }, overview: { relatedCount: 0, actionCount: 0 }, discovery: { applies: true, basis: 'LINKED_CANDIDATE', incidents: [{ key: 'B-1' }, { key: 'B-2' }] } };
  assert.deepEqual(seg(flowView(multi)), ['This review A-1', 'candidate incidents B-1, B-2', '0 related work items · 0 corrective-action candidates']);
});

// --- remediation health -------------------------------------------------------------------

test('remediation health: overdue first, then open, then all done, then none', () => {
  assert.deepEqual(remediationHealth({ overdueCount: 2, openCount: 3, actionCount: 4 }), { label: '2 overdue', appearance: 'moved', isBold: true });
  assert.deepEqual(remediationHealth({ overdueCount: 0, openCount: 3, actionCount: 4 }), { label: '3 open of 4', appearance: 'inprogress', isBold: false });
  assert.deepEqual(remediationHealth({ overdueCount: 0, openCount: 0, actionCount: 4 }), { label: 'All candidates done in Jira', appearance: 'success', isBold: false });
  assert.deepEqual(remediationHealth({ overdueCount: 0, openCount: 0, actionCount: 0 }), { label: 'No candidates', appearance: 'default', isBold: false });
  // Defensive: missing or malformed counts never throw and never invent numbers.
  assert.deepEqual(remediationHealth(undefined), { label: 'No candidates', appearance: 'default', isBold: false });
  assert.deepEqual(remediationHealth({ overdueCount: 'x', openCount: null }), { label: 'No candidates', appearance: 'default', isBold: false });
});

test('health and flow wording never claim the incident was fixed or remediated', () => {
  const healthCopy = JSON.stringify(remediationHealth({ overdueCount: 0, openCount: 0, actionCount: 2 }));
  const flowCopy = JSON.stringify(flowView({ incident: { key: 'A-1' }, overview: { relatedCount: 1, actionCount: 1, openCount: 1, overdueCount: 1 }, discovery: { applies: false } }));
  for (const copy of [healthCopy, flowCopy]) {
    assert.doesNotMatch(copy, /\b(fixed|remediated|resolved the incident|verified fix|delivered)\b/i);
  }
});

test('integration: health is consistent with the real trail overview', async () => {
  const t = await trailFor(INCIDENT, '1000');
  const h = remediationHealth(t.overview);
  assert.equal(h.label, `${t.overview.overdueCount} overdue`); // FIXTURE-1 is overdue
  assert.equal(h.appearance, 'moved');
  assert.equal(h.isBold, true);
});
