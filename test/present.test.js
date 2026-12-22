// Presentation helper tests: wording rules, link safety, evidence chips. No live data involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COPY, FOLLOW_THROUGH_UI, artifactAppearance, coverageSummary, errorCopy, evidenceCell, fmtAge, fmtDate, issueUrl, relationText, signalChips } from '../src/frontend/present.js';
import { FOLLOW_THROUGH } from '../src/backend/classify.js';

test('coverageSummary (related-work table cell) states every category state in plain words (M1.5)', () => {
  const cov = (/** @type {any} */ attachments, /** @type {any} */ timeSpent, /** @type {any} */ development) => ({ workflow: { done: false }, attachments, timeSpent, development });
  assert.equal(coverageSummary(cov({ state: 'AVAILABLE', count: 2, items: [] }, { state: 'AVAILABLE', seconds: 5400 }, { state: 'AVAILABLE', count: 1 })), 'Attachments: 2 · Time: 1h 30m · Development: 1 artifact returned');
  // Found during the M1.5 scenario run: "None attached" was shortened to a capitalised "None".
  assert.equal(coverageSummary(cov({ state: 'ABSENT', count: 0, items: [] }, { state: 'ABSENT', seconds: null }, { state: 'ABSENT', count: 0 })), 'Attachments: none attached · Time: none logged · Development: none returned');
  assert.equal(coverageSummary(cov({ state: 'UNAVAILABLE', count: null, items: [] }, { state: 'UNAVAILABLE', seconds: null }, { state: 'UNAVAILABLE', count: null })), 'Attachments: could not check · Time: unavailable · Development: could not load');
  assert.equal(coverageSummary(cov({ state: 'NOT_RETRIEVED', count: null, items: [] }, { state: 'NOT_RETRIEVED', seconds: null }, { state: 'LIMITED', count: null })), 'Attachments: not retrieved · Time: not retrieved · Development: not checked');
});

test('every backend follow-through classification has a UI label, with the agreed wording', () => {
  assert.deepEqual(Object.keys(FOLLOW_THROUGH_UI).sort(), Object.keys(FOLLOW_THROUGH).sort());
  assert.deepEqual(Object.values(FOLLOW_THROUGH_UI).map((x) => x.label).sort(), ['Delivered evidence linked', 'Done, evidence unavailable', 'In progress', 'Needs attention', 'Overdue']);
});

test('empty evidence copy is exact and no UI copy claims a fix', () => {
  assert.equal(COPY.noEvidence, 'No linked delivery evidence found.');
  const all = JSON.stringify(COPY) + JSON.stringify(FOLLOW_THROUGH_UI) + COPY.noActionsBody(2);
  assert.doesNotMatch(all, /\b(fixed|remediated|not implemented|was not fixed)\b/i);
});

test('issueUrl: only https site URL + valid key; everything else yields no link', () => {
  assert.equal(issueUrl('https://example.atlassian.net', 'SECOPS-151'), 'https://example.atlassian.net/browse/SECOPS-151');
  assert.equal(issueUrl('https://example.atlassian.net/some/path', 'AB_C-9'), 'https://example.atlassian.net/browse/AB_C-9');
  for (const [site, key] of [['http://example.atlassian.net', 'A-1'], ['javascript:alert(1)', 'A-1'], ['https://x', 'a-1'], ['https://x', 'A-1/../../evil'], ['https://x', null], [null, 'A-1']]) {
    assert.equal(issueUrl(site, key), null, `${site} ${key}`);
  }
});

test('evidenceCell distinguishes unavailable, not loaded, none linked and real counts', () => {
  assert.deepEqual(evidenceCell({ state: 'ERROR' }), { text: 'Unavailable', tone: 'warning' });
  assert.deepEqual(evidenceCell({ state: 'NOT_LOADED' }), { text: 'Not loaded', tone: 'subtle' });
  assert.deepEqual(evidenceCell({ state: 'LOADED', counts: {} }), { text: 'None linked', tone: 'subtle' });
  assert.equal(evidenceCell({ state: 'LOADED', counts: { pullRequests: 2, mergedPullRequests: 1, builds: 1, deployments: 1, commits: 3 } }).text, '2 PRs (1 merged) · 1 build · 1 deployment · 3 commits');
});

test('signal chips keep Jira Done, PR exists, PR merged, build and deployment separate; unknown when not loaded', () => {
  const s = { jiraDone: true, prExists: true, prMerged: false, buildSucceeded: false, deploymentExists: false };
  assert.deepEqual(signalChips(s, true), [
    { label: 'Jira: Done', met: true },
    { label: 'PR exists', met: true },
    { label: 'PR merged', met: false },
    { label: 'Build succeeded', met: false },
    { label: 'Deployment exists', met: false },
  ]);
  assert.deepEqual(signalChips(s, false).slice(1).map((c) => c.met), [null, null, null, null]);
});

test('error copy covers every state and never leaks backend details', () => {
  for (const errorKind of ['MISSING_SCOPE', 'NOT_PERMITTED', 'NOT_FOUND', 'UNAUTHENTICATED', 'RATE_LIMITED', 'NO_CONTEXT', 'HTTP', 'TRANSPORT', 'UNEXPECTED']) {
    for (const source of ['JIRA', 'TEAMWORK_GRAPH', null]) {
      const c = errorCopy({ source, errorKind });
      assert.ok(c.title && c.body, errorKind);
      assert.ok(['warning', 'error'].includes(c.appearance));
    }
  }
  assert.match(errorCopy({ source: 'JIRA', errorKind: 'MISSING_SCOPE' }).body, /site admin must approve/);
  assert.match(errorCopy({ source: 'JIRA', errorKind: 'HTTP' }).body, /temporary/);
});

test('formatting helpers', () => {
  assert.equal(fmtDate('2026-12-01T10:00:00Z'), '2026-12-01');
  assert.equal(fmtDate(null), '—');
  assert.equal(fmtAge(0), '0d');
  assert.equal(fmtAge(null), '—');
  assert.equal(relationText([{ label: 'is blocked by' }, { label: 'Subtask' }]), 'is blocked by · Subtask');
  assert.equal(artifactAppearance('MERGED'), 'success');
  assert.equal(artifactAppearance('FAILED'), 'removed');
  assert.equal(artifactAppearance('weird'), 'default');
});
