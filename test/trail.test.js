// End-to-end view-model tests over SYNTHETIC Jira and Teamwork Graph fixtures (see test/fixtures).
// They prove RemedyTrail's handling logic, not live behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../src/backend/graph.js';
import { createJiraClient, JiraError } from '../src/backend/jira.js';
import { buildTrail, MAX_ACTIONS_WITH_EVIDENCE, toErrorResult } from '../src/backend/trail.js';
import { CLOUD_ID, ari, fakeTransport } from './fixtures/synthetic-graph.js';
import { FULL, INCIDENT, fakeJiraTransport } from './fixtures/synthetic-jira.js';

const NOW = new Date('2026-12-18T10:00:00Z');

/** @param {{ jira?: Parameters<typeof fakeJiraTransport>[0], graph?: Parameters<typeof fakeTransport>[0] }} [opts] */
function run(opts = {}) {
  const j = fakeJiraTransport(opts.jira);
  const g = fakeTransport(opts.graph);
  const clients = { jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) };
  return { jiraCalls: j.calls, graphCalls: g.calls, promise: /** @type {Promise<any>} */ (buildTrail(clients, { cloudId: CLOUD_ID, issueId: '1000', now: NOW })) };
}
const byKey = (/** @type {any[]} */ rows, /** @type {string} */ key) => rows.find((r) => r.key === key);

test('full scenario: Jira relationships, classification, evidence and follow-through', async () => {
  const { promise, jiraCalls, graphCalls } = run();
  const t = await promise;
  assert.equal(t.state, 'OK');
  assert.deepEqual(t.incident, { id: '1000', key: 'FIXTURE-0', summary: 'Checkout outage: connection pool exhausted', issueType: 'Incident', status: 'Post-incident review', statusCategory: 'indeterminate' });

  // Calls: one GET issue, one search; development evidence for the 4 corrective actions first, then
  // the unclassified Bug (M1.5). Never the opened incident.
  assert.deepEqual(jiraCalls.map((c) => c.kind), ['getIssue', 'search']);
  assert.deepEqual(graphCalls.slice(0, 3).map((c) => c.vars.id).every((id) => id !== ari(2001)), true);
  assert.deepEqual(graphCalls.map((c) => c.vars.id).sort(), [ari(1001), ari(1002), ari(1003), ari(1004), ari(2001)]);
  const bug = byKey(t.related, 'FIXTURE-9');
  assert.equal(bug.evidence.state, 'LOADED');
  assert.deepEqual(bug.coverage.development, { state: 'ABSENT', count: 0 });
  assert.equal(bug.followThrough, undefined, 'unclassified work never gets a follow-through classification');

  assert.deepEqual(t.actions.map((/** @type {any} */ a) => a.key).sort(), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);
  assert.deepEqual(t.related.map((/** @type {any} */ r) => r.key), ['FIXTURE-9']);

  const a1 = byKey(t.actions, 'FIXTURE-1');
  assert.deepEqual(a1.relations, [{ kind: 'LINK', label: 'is blocked by', linkType: 'Blocks', direction: 'INWARD' }]);
  assert.deepEqual(a1.owner, { accountId: 'fixture-account-1', name: 'Fixture Owner One' });
  assert.equal(a1.followThrough.classification, 'OVERDUE');
  assert.match(a1.followThrough.reasons[0], /^Due 2026-12-01, 17 day\(s\) ago$/);
  assert.equal(a1.evidence.signals.prExists, true);
  assert.equal(a1.evidence.signals.prMerged, false);
  assert.equal(a1.ageDays, 28);

  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.deepEqual(a2.relations.map((/** @type {any} */ r) => `${r.direction}:${r.label}`), ['OUTWARD:relates to', 'INWARD:is caused by']);
  assert.equal(a2.followThrough.classification, 'DELIVERED_EVIDENCE_LINKED');
  assert.deepEqual(a2.evidence.signals, { jiraDone: true, prExists: true, prMerged: true, buildSucceeded: true, deploymentExists: true, deploymentSucceeded: true, productionDeploymentSucceeded: true });
  assert.equal(a2.ageDays, 8); // created -> resolved for done work
  assert.deepEqual(a2.evidence.items.map((/** @type {any} */ i) => i.type), ['DEPLOYMENT', 'BUILD', 'PULL_REQUEST']);

  const a3 = byKey(t.actions, 'FIXTURE-3');
  assert.deepEqual(a3.relations, [{ kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null }]);
  assert.equal(a3.followThrough.classification, 'NEEDS_ATTENTION');
  assert.deepEqual(a3.followThrough.reasons, ['No owner', 'No due date']);
  assert.equal(a3.evidence.summary, 'No linked delivery evidence found');

  const a4 = byKey(t.actions, 'FIXTURE-4');
  assert.deepEqual(a4.relations, [{ kind: 'CHILD', label: 'Child', linkType: null, direction: null }]);
  assert.equal(a4.followThrough.classification, 'IN_PROGRESS');

  assert.deepEqual(t.overview, { relatedCount: 5, directCount: 5, discoveredCount: 0, actionCount: 4, openCount: 3, overdueCount: 1, withEvidenceCount: 2, evidenceUnknownCount: 0 });
  assert.deepEqual(t.partial, { details: false, evidence: false, discovery: false });
  assert.deepEqual(t.warnings, []);
  assert.equal(t.classifier.source, 'DEFAULT');
});

test('metrics are derived from the returned rows, never hardcoded', async () => {
  const t = await run().promise;
  const a = t.actions;
  assert.equal(t.overview.actionCount, a.length);
  assert.equal(t.overview.openCount, a.filter((/** @type {any} */ x) => !x.done).length);
  assert.equal(t.overview.overdueCount, a.filter((/** @type {any} */ x) => x.followThrough.classification === 'OVERDUE').length);
  assert.equal(t.overview.withEvidenceCount, a.filter((/** @type {any} */ x) => x.evidence.count > 0).length);
  assert.equal(t.overview.relatedCount, a.length + t.related.length);
});

test('no related work: explicit empty result (not an error)', async () => {
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: [], subtasks: [] } };
  const t = await run({ jira: { issue, search: [] } }).promise;
  assert.equal(t.state, 'OK');
  assert.equal(t.overview.relatedCount, 0);
  assert.deepEqual(t.actions, []);
  assert.deepEqual(t.related, []);
});

test('related items but none of a configured action type: zero actions, all listed as related', async () => {
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: [INCIDENT.fields.issuelinks[3]], subtasks: [] } };
  const { promise, graphCalls } = run({ jira: { issue, search: [FULL['2001']] } });
  const t = await promise;
  assert.equal(t.overview.actionCount, 0);
  assert.equal(t.related.length, 1);
  // M1.5: the unclassified item is still checked for development evidence, and stays unclassified.
  assert.equal(graphCalls.length, 1);
  assert.equal(t.related[0].evidence.state, 'LOADED');
  assert.equal(t.overview.withEvidenceCount, 0, 'overview metrics still count corrective actions only');
});

test('search failure: links and subtasks still shown with limited details, flagged partial (never empty)', async () => {
  const { promise } = run({ jira: { override: (req) => (req.kind === 'search' ? { status: 503, body: null } : null) } });
  const t = await promise;
  assert.equal(t.state, 'OK');
  assert.equal(t.partial.details, true);
  assert.match(t.warnings.join(' '), /could not be loaded from Jira/);
  assert.deepEqual(t.actions.map((/** @type {any} */ a) => a.key).sort(), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3']); // child FIXTURE-4 needs the search
  const a1 = byKey(t.actions, 'FIXTURE-1');
  assert.equal(a1.detailsLoaded, false);
  assert.equal(a1.owner, null);
  // Unknown owner/due must not be reported as "No owner" / "No due date".
  assert.ok(!a1.followThrough.reasons.includes('No owner'));
  assert.equal(a1.followThrough.classification, 'IN_PROGRESS');
});

test('search rate limited: specific warning', async () => {
  const t = await run({ jira: { override: (req) => (req.kind === 'search' ? { status: 429, body: {} } : null) } }).promise;
  assert.match(t.warnings[0], /rate limiting/);
});

test('opened work item cannot be read: whole panel fails with a safe Jira error', async () => {
  await assert.rejects(run({ jira: { override: (req) => (req.kind === 'getIssue' ? { status: 404, body: { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }, requestId: 'jira-404' } : null) } }).promise, (/** @type {any} */ err) => {
    assert.ok(err instanceof JiraError);
    assert.deepEqual(toErrorResult(err), { state: 'ERROR', source: 'JIRA', errorKind: 'NOT_FOUND', retryable: false, requestId: 'jira-404' });
    return true;
  });
});

test('an evidence failure for one action is isolated, counted as unknown, and flagged partial', async () => {
  const t = await run({ graph: { override: (_op, vars) => (vars.id === ari(1001) ? { status: 200, body: { errors: [{ message: 'Not permitted' }], extensions: { request_id: 'twg-1' } } } : null) } }).promise;
  const a1 = byKey(t.actions, 'FIXTURE-1');
  assert.deepEqual({ state: a1.evidence.state, errorKind: a1.evidence.errorKind, requestId: a1.evidence.requestId }, { state: 'ERROR', errorKind: 'NOT_PERMITTED', requestId: 'twg-1' });
  assert.equal(byKey(t.actions, 'FIXTURE-2').evidence.state, 'LOADED');
  assert.equal(t.overview.evidenceUnknownCount, 1);
  assert.equal(t.partial.evidence, true);
  assert.match(t.warnings.join(' '), /could not be loaded for 1 corrective action/);
});

test('done action whose evidence failed is "Done, evidence unavailable", never "delivered"', async () => {
  const t = await run({ graph: { override: (_op, vars) => (vars.id === ari(1002) ? { status: 500, body: null } : null) } }).promise;
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.equal(a2.followThrough.classification, 'DONE_EVIDENCE_UNAVAILABLE');
  assert.deepEqual(a2.followThrough.reasons, ['Delivery evidence could not be loaded']);
});

test(`evidence is fetched for at most ${MAX_ACTIONS_WITH_EVIDENCE} actions; the rest are NOT_LOADED`, async () => {
  const many = Array.from({ length: MAX_ACTIONS_WITH_EVIDENCE + 2 }, (_, i) => ({ id: String(3000 + i), key: `FIXTURE-${100 + i}`, fields: { summary: `Action ${i}`, issuetype: { name: 'Corrective action' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, parent: { id: '1000' } } }));
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: [], subtasks: [] } };
  const { promise, graphCalls } = run({ jira: { issue, search: many } });
  const t = await promise;
  assert.equal(graphCalls.length, MAX_ACTIONS_WITH_EVIDENCE);
  assert.equal(t.actions.filter((/** @type {any} */ a) => a.evidence.state === 'NOT_LOADED').length, 2);
  assert.equal(t.overview.evidenceUnknownCount, 2);
  assert.match(t.warnings.join(' '), /first 30 of 32/);
});

test('no false completion claims anywhere in the view model', async () => {
  for (const opts of [{}, { graph: { artifacts: {} } }]) {
    const t = await run(opts).promise;
    // Everything generated per item, plus warnings. The fixed disclaimer is checked separately:
    // it legitimately says evidence does NOT prove the cause is "remediated".
    const json = JSON.stringify({ actions: t.actions, related: t.related, overview: t.overview, warnings: t.warnings });
    assert.doesNotMatch(json, /\b(fixed|remediated|resolved the incident|verified fix|not implemented|was not fixed)\b/i);
    assert.match(t.disclaimer, /None of them, alone or together, proves/);
  }
});

test('toErrorResult never exposes messages, and labels the source', () => {
  assert.deepEqual(toErrorResult(new Error('secret detail')), { state: 'ERROR', source: null, errorKind: 'UNEXPECTED', retryable: false, requestId: null });
  assert.deepEqual(toErrorResult(new JiraError('RATE_LIMITED', 'x', { retryable: true })), { state: 'ERROR', source: 'JIRA', errorKind: 'RATE_LIMITED', retryable: true, requestId: null });
});
