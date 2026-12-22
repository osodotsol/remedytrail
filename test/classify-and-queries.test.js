import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CLASSIFIER_CONFIG, MAX_EVIDENCE_ITEMS, ageDays, dueState, evidenceItems, evidenceSignals, followThrough, groupEvidence, isCorrectiveAction, safeUrl, summarizeEvidence } from '../src/backend/classify.js';
import { ARTIFACTS_OPERATION, ARTIFACTS_QUERY, jiraIssueAri } from '../src/backend/queries.js';
import { ARTIFACTS, CLOUD_ID, ari } from './fixtures/synthetic-graph.js';

const NOW = new Date('2026-12-18T10:00:00Z');

test('only configured action work types are corrective actions (case-insensitive)', () => {
  assert.equal(isCorrectiveAction({ issueType: { name: 'Priority action' } }), true);
  assert.equal(isCorrectiveAction({ issueType: { name: '  IMPROVEMENT action ' } }), true);
  for (const name of ['Bug', 'Task', 'Story', 'Incident', 'Post-incident review', '']) {
    assert.equal(isCorrectiveAction({ issueType: { name } }), false, name);
  }
  assert.equal(isCorrectiveAction({}), false);
  assert.equal(isCorrectiveAction({ issueType: { name: 'Task' } }, { actionIssueTypes: ['Task'] }), true);
  assert.ok(Object.isFrozen(DEFAULT_CLASSIFIER_CONFIG));
});

test('due state: overdue, due today, upcoming, done, none', () => {
  assert.equal(dueState({ dueAt: '2026-12-17' }, NOW), 'OVERDUE');
  assert.equal(dueState({ dueAt: '2026-12-18T00:00:00Z' }, NOW), 'DUE_TODAY');
  assert.equal(dueState({ dueAt: '2027-01-05' }, NOW), 'UPCOMING');
  assert.equal(dueState(/** @type {any} */ ({ dueAt: '2026-12-01', status: { statusCategory: { key: 'done' } } }), NOW), 'DONE');
  assert.equal(dueState(/** @type {any} */ ({ dueAt: '2026-12-01', resolvedAt: '2026-12-02' }), NOW), 'DONE');
  assert.equal(dueState({ dueAt: null }, NOW), 'NO_DUE_DATE');
  assert.equal(dueState({ dueAt: 'not-a-date' }, NOW), 'NO_DUE_DATE');
});

test('evidence wording: exact empty message, and never claims a fix', () => {
  assert.equal(summarizeEvidence(groupEvidence([])), 'No linked delivery evidence found');
  const s1 = summarizeEvidence(groupEvidence(ARTIFACTS[ari(1001)]));
  assert.equal(s1, 'Linked delivery evidence: 1 pull request, 1 commit');
  const s2 = summarizeEvidence(groupEvidence(ARTIFACTS[ari(1002)]));
  assert.equal(s2, 'Linked delivery evidence: 1 pull request (1 merged), 1 build, 1 deployment (1 successful to a production environment)');
  for (const s of [s1, s2]) assert.doesNotMatch(s, /\b(fixed|resolved|remediated|verified|not implemented)\b/i);
});

test('groupEvidence de-duplicates by id and counts unknown types', () => {
  const g = groupEvidence([
    { __typename: 'ExternalPullRequest', id: 'p' },
    { __typename: 'ExternalPullRequest', id: 'p' },
    { __typename: 'ExternalDesign', id: 'x' },
  ]);
  assert.equal(g.pullRequests.length, 1);
  assert.equal(g.other, 1);
});

test('work item ARI uses the documented format and rejects issue keys', () => {
  assert.equal(jiraIssueAri(CLOUD_ID, '10000'), `ari:cloud:jira:${CLOUD_ID}:issue/10000`);
  assert.throws(() => jiraIssueAri(CLOUD_ID, 'PROJ-123'));
  assert.throws(() => jiraIssueAri('', '1'));
});

test('query documents: valid operation-name shape, curated fields, pagination args, balanced braces', () => {
  const shape = /^[A-Za-z0-9]{3,}_[A-Za-z0-9]{4,}$/;
  for (const [op, q, field] of [[ARTIFACTS_OPERATION, ARTIFACTS_QUERY, 'jiraWorkItemDevelopmentArtifacts']]) {
    assert.match(op, shape);
    assert.ok(op.length <= 100);
    assert.ok(q.startsWith(`query ${op}(`));
    assert.ok(q.includes(`${field}(id: $id`));
    assert.ok(q.includes('first: $first, after: $after'));
    assert.ok(q.includes('pageInfo { hasNextPage endCursor }'));
    assert.equal((q.match(/{/g) ?? []).length, (q.match(/}/g) ?? []).length);
    assert.doesNotMatch(q, /\bmutation\b/);
  }
  // Every documented artifact type the panel shows is selected with an inline fragment.
  for (const t of ['ExternalPullRequest', 'ExternalCommit', 'ExternalBranch', 'ExternalBuild', 'ExternalDeployment', 'ExternalRepository']) {
    assert.ok(ARTIFACTS_QUERY.includes(`... on ${t} {`), t);
  }
});

// --- M1: follow-through classification -------------------------------------------------------

const open = (/** @type {Record<string, any>} */ o = {}) => ({ assignee: { accountId: 'a' }, dueAt: '2027-01-10', status: { statusCategory: { key: 'indeterminate' } }, resolvedAt: null, detailsLoaded: true, ...o });
const done = (/** @type {Record<string, any>} */ o = {}) => open({ status: { statusCategory: { key: 'done' } }, resolvedAt: '2026-12-10T00:00:00Z', ...o });
const loaded = (/** @type {any[]} */ nodes) => ({ state: /** @type {const} */ ('LOADED'), groups: groupEvidence(nodes) });

test('follow-through: overdue, needs attention, in progress', () => {
  assert.equal(followThrough(open({ dueAt: '2026-12-01' }), loaded([]), NOW).classification, 'OVERDUE');
  const na = followThrough(open({ assignee: null, dueAt: null }), loaded([]), NOW);
  assert.equal(na.classification, 'NEEDS_ATTENTION');
  assert.deepEqual(na.reasons, ['No owner', 'No due date']);
  assert.equal(followThrough(open(), loaded([]), NOW).classification, 'IN_PROGRESS');
  // Overdue wins over missing owner, but the reason is kept.
  const od = followThrough(open({ dueAt: '2026-12-01', assignee: null }), loaded([]), NOW);
  assert.equal(od.classification, 'OVERDUE');
  assert.ok(od.reasons.includes('No owner'));
});

test('follow-through: done work is "delivered evidence linked" only with merged PR, successful build or deployment', () => {
  assert.equal(followThrough(done(), loaded([{ __typename: 'ExternalPullRequest', id: 'p', status: 'MERGED' }]), NOW).classification, 'DELIVERED_EVIDENCE_LINKED');
  // Raw nodes use the query's response aliases (buildState / deploymentState).
  assert.equal(followThrough(done(), loaded([{ __typename: 'ExternalBuild', id: 'b', buildState: 'SUCCESSFUL' }]), NOW).classification, 'DELIVERED_EVIDENCE_LINKED');
  assert.equal(followThrough(done(), loaded([{ __typename: 'ExternalDeployment', id: 'd', deploymentState: 'SUCCESSFUL', environment: { type: 'STAGING' } }]), NOW).classification, 'DELIVERED_EVIDENCE_LINKED');
  // Open PR / failed build / branch only: not delivered.
  const weak = followThrough(done(), loaded([{ __typename: 'ExternalPullRequest', id: 'p', status: 'OPEN' }, { __typename: 'ExternalBuild', id: 'b', buildState: 'FAILED' }, { __typename: 'ExternalBranch', id: 'x' }]), NOW);
  assert.equal(weak.classification, 'DONE_EVIDENCE_UNAVAILABLE');
  assert.match(weak.reasons[0], /nothing merged, built or deployed/);
  assert.deepEqual(followThrough(done(), loaded([]), NOW).reasons, ['No linked delivery evidence found']);
  assert.deepEqual(followThrough(done(), { state: 'ERROR' }, NOW).reasons, ['Delivery evidence could not be loaded']);
  assert.deepEqual(followThrough(done(), { state: 'NOT_LOADED' }, NOW).reasons, ['Delivery evidence could not be loaded']);
});

test('follow-through never claims a fix, and evidence alone never marks open work as delivered', () => {
  const strong = loaded([{ __typename: 'ExternalPullRequest', id: 'p', status: 'MERGED' }, { __typename: 'ExternalDeployment', id: 'd', deploymentState: 'SUCCESSFUL', environment: { type: 'PRODUCTION' } }]);
  assert.equal(followThrough(open(), strong, NOW).classification, 'IN_PROGRESS');
  for (const item of [open(), done(), open({ assignee: null }), open({ dueAt: '2026-01-01' })]) {
    for (const ev of [strong, loaded([]), { state: /** @type {const} */ ('ERROR') }]) {
      const r = followThrough(item, ev, NOW);
      assert.doesNotMatch(r.reasons.join(' '), /\b(fixed|remediated|not implemented|verified)\b/i);
    }
  }
});

test('evidence signals are independent facts', () => {
  const g = groupEvidence([{ __typename: 'ExternalPullRequest', id: 'p', status: 'OPEN' }, { __typename: 'ExternalDeployment', id: 'd', deploymentState: 'FAILED' }]);
  assert.deepEqual(evidenceSignals(open(), g), { jiraDone: false, prExists: true, prMerged: false, buildSucceeded: false, deploymentExists: true, deploymentSucceeded: false, productionDeploymentSucceeded: false });
  assert.deepEqual(evidenceSignals(done(), null), { jiraDone: true, prExists: false, prMerged: false, buildSucceeded: false, deploymentExists: false, deploymentSucceeded: false, productionDeploymentSucceeded: false });
});

test('ageDays: created to now for open work, created to resolved for done work', () => {
  assert.equal(ageDays({ createdAt: '2026-12-08T10:00:00.000+0000' }, NOW), 10);
  assert.equal(ageDays({ createdAt: '2026-12-01T00:00:00Z', resolvedAt: '2026-12-04T00:00:00Z' }, NOW), 3);
  assert.equal(ageDays({ createdAt: null }, NOW), null);
});

test('safeUrl allows only http(s); evidence rows drop unsafe URLs and are capped', () => {
  assert.equal(safeUrl('https://example.invalid/pr/1'), 'https://example.invalid/pr/1');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '/relative', 'not a url', null, 42]) assert.equal(safeUrl(bad), null, String(bad));
  const nodes = Array.from({ length: MAX_EVIDENCE_ITEMS + 3 }, (_, i) => ({ __typename: 'ExternalCommit', id: `c${i}`, message: `m${i}\nsecond line`, url: i === 0 ? 'javascript:alert(1)' : `https://example.invalid/c/${i}` }));
  const { items, hiddenCount } = evidenceItems(groupEvidence(nodes));
  assert.equal(items.length, MAX_EVIDENCE_ITEMS);
  assert.equal(hiddenCount, 3);
  assert.equal(items[0].url, null);
  assert.equal(items[0].title, 'm0');
});
