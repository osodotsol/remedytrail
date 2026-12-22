// Evidence coverage (M1.5) contract tests over SYNTHETIC Jira and Teamwork Graph fixtures.
// Contract: docs/EVIDENCE_MODEL.md. No live data, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachmentEvidence, buildCoverage, developmentCoverage, resolutionEvidence, timeSpentEvidence } from '../src/backend/evidence.js';
import { toWorkItem } from '../src/backend/relations.js';
import { createJiraClient } from '../src/backend/jira.js';
import { createGraphClient } from '../src/backend/graph.js';
import { buildTrail, MAX_ITEMS_WITH_EVIDENCE } from '../src/backend/trail.js';
import { createGetTrail } from '../src/backend/get-trail.js';
import { COVERAGE_SCOPE_NOTE, VERIFICATION_NOTE, coverageGaps, coverageLines, coverageSummary, fmtDuration, isQuietAction } from '../src/frontend/present.js';
import { CLOUD_ID, ari, connectionBody, fakeTransport } from './fixtures/synthetic-graph.js';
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

/** Synthetic Jira attachment metadata (with fields RemedyTrail must drop). */
const att = (/** @type {string|number} */ id, /** @type {string} */ filename, /** @type {Record<string, any>} */ extra = {}) =>
  ({ id, filename, created: '2026-12-01T00:00:00.000+0000', ...extra });

/** A full-details issue as returned by the related-items search. */
const fullIssue = (/** @type {string} */ id, /** @type {Record<string, any>} */ fields) => ({ id, key: `FIXTURE-${id}`, fields });

/** All standard full search issues (excluding the opened incident and the PIR incident), with field overrides. */
const searchAllWith = (/** @type {Record<string, Record<string, any>>} */ fieldOverrides = {}) =>
  Object.values(FULL)
    .filter((i) => i.id !== '1000' && i.id !== '6000')
    .map((i) => (fieldOverrides[i.id] ? { ...i, fields: { ...i.fields, ...fieldOverrides[i.id] } } : i));

// --- 1. Attachment normalisation -----------------------------------------------------------------

test('attachments: only id, clipped filename (<=80) and createdAt are kept; duplicates and non-numeric ids dropped; max 5 listed', () => {
  const longName = `${'a'.repeat(120)}.pdf`;
  const fields = {
    attachment: [
      att('10', 'first-QA.pdf', { created: '2026-12-01T01:00:00Z', content: 'https://example.invalid/rest/api/3/attachment/content/10', thumbnail: 'https://example.invalid/rest/api/3/attachment/thumbnail/10', self: 'https://example.invalid/rest/api/3/attachment/10', author: { displayName: 'Fixture Author' }, mimeType: 'application/pdf', size: 111 }),
      att(11, longName, { created: '2026-12-01T02:00:00Z' }),
      att('10', 'duplicate-QA.pdf', { created: '2026-12-01T03:00:00Z' }),
      att('abc-1', 'non-numeric-QA.pdf'),
      att('12', 'third-QA.pdf', { created: 12345 }),
      att('13', 'fourth-QA.pdf'),
      att('14', 'fifth-QA.pdf'),
      att('15', 'sixth-QA.pdf'),
      { filename: 'missing-id-QA.pdf' },
      null,
    ],
  };
  const a = attachmentEvidence(fields, true);
  assert.equal(a.state, 'AVAILABLE');
  assert.equal(a.count, 6, 'full count covers every valid, de-duplicated attachment');
  assert.equal(a.hiddenCount, 1);
  assert.equal(a.items.length, 5);
  assert.deepEqual(a.items.map((i) => i.id), ['10', '11', '12', '13', '14']);
  for (const item of a.items) assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'id', 'name']);
  assert.deepEqual(a.items[0], { id: '10', name: 'first-QA.pdf', createdAt: '2026-12-01T01:00:00Z' });
  const clipped = a.items[1].name;
  assert.equal(clipped?.length, 80, 'long filename is clipped to at most 80 characters');
  assert.ok(String(clipped).endsWith('…'));
  assert.equal(a.items[2].createdAt, null, 'non-string created is not kept');
  const names = a.items.map((i) => i.name);
  assert.ok(!names.includes('duplicate-QA.pdf'), 'duplicate id collapses (first wins)');
  assert.ok(!names.includes('non-numeric-QA.pdf'), 'non-numeric id is dropped');
  assert.ok(!names.includes('missing-id-QA.pdf'), 'missing id is dropped');

  // Blank filename -> null; an exactly-80-character filename is not clipped.
  const edge = attachmentEvidence({ attachment: [att('1', '   '), att('2', 'b'.repeat(80))] }, true);
  assert.equal(edge.items[0].name, null);
  assert.equal(edge.items[1].name, 'b'.repeat(80));
});

// --- 2. Missing attachment field ----------------------------------------------------------------

test('attachments: a missing or non-array field on a fully loaded item is UNAVAILABLE with count null, never 0', () => {
  for (const fields of [{ summary: 'No attachment field' }, { attachment: null }, { attachment: {} }, { attachment: 'none' }]) {
    assert.deepEqual(attachmentEvidence(fields, true), { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 });
  }
  const item = toWorkItem(FULL['1001'], true);
  assert.ok(item);
  assert.deepEqual(item.attachments, { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 });
  const cov = buildCoverage(item, false, { state: 'LOADED', count: 0 });
  assert.deepEqual(cov.attachments, { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 });
  assert.deepEqual(cov.deliverable, { state: 'UNAVAILABLE', candidateCount: null, confirmed: false, sources: ['ATTACHMENT'] });
});

// --- 3. Explicit empty attachment array ---------------------------------------------------------

test('attachments: an explicit empty array is ABSENT with count 0; an array with only dropped entries is also ABSENT', () => {
  assert.deepEqual(attachmentEvidence({ attachment: [] }, true), { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 });
  assert.deepEqual(
    attachmentEvidence({ attachment: [att('abc', 'x.pdf'), { filename: 'no-id.pdf' }] }, true),
    { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 },
  );
  const item = toWorkItem({ ...FULL['1001'], fields: { ...FULL['1001'].fields, attachment: [] } }, true);
  assert.ok(item);
  assert.deepEqual(item.attachments, { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 });
});

// --- 4. Positive counts flow through trail -> coverage -> presentation --------------------------

test('positive attachment counts and logged time flow through trail -> coverage -> coverageLines/coverageSummary', async () => {
  const attachments = Array.from({ length: 7 }, (_, i) => att(String(900 + i), `evidence-${i}-QA.pdf`));
  const t = await run({ jira: { search: searchAllWith({ '1002': { attachment: attachments, timespent: 5400, resolution: { name: 'Done' } } }) } }).promise;
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.equal(a2.coverage.attachments.state, 'AVAILABLE');
  assert.equal(a2.coverage.attachments.count, 7);
  assert.equal(a2.coverage.attachments.items.length, 5);
  assert.equal(a2.coverage.attachments.hiddenCount, 2);
  assert.deepEqual(a2.coverage.deliverable, { state: 'AVAILABLE', candidateCount: 7, confirmed: false, sources: ['ATTACHMENT'] });
  assert.deepEqual(a2.coverage.timeSpent, { state: 'AVAILABLE', seconds: 5400 });

  const lines = coverageLines(a2.coverage);
  const attLine = lines.find((l) => l.key === 'attachments');
  assert.ok(attLine);
  assert.equal(attLine.value, '7 attached');
  assert.match(attLine.note ?? '', /Possible deliverable, not confirmed as the requested one/);
  assert.match(attLine.note ?? '', /evidence-0-QA\.pdf/);
  assert.match(attLine.note ?? '', /\(\+2 more\)/);
  const timeLine = lines.find((l) => l.key === 'time');
  assert.ok(timeLine);
  assert.equal(timeLine.value, '1h 30m');

  assert.equal(coverageSummary(a2.coverage), 'Attachments: 7 · Time: 1h 30m · Development: 3 artifacts returned');
});

// --- 5. Time spent, resolution and abbreviated items -------------------------------------------

test('time spent: missing is UNAVAILABLE (never zero); null and 0 are ABSENT with distinct seconds; positive AVAILABLE; invalid UNAVAILABLE', () => {
  assert.deepEqual(timeSpentEvidence({}, true), { state: 'UNAVAILABLE', seconds: null });
  assert.deepEqual(timeSpentEvidence({ timespent: null }, true), { state: 'ABSENT', seconds: null });
  assert.deepEqual(timeSpentEvidence({ timespent: 0 }, true), { state: 'ABSENT', seconds: 0 });
  assert.deepEqual(timeSpentEvidence({ timespent: 3600 }, true), { state: 'AVAILABLE', seconds: 3600 });
  for (const bad of [-1, -3600, NaN, Infinity, -Infinity, '3600', true, {}, []]) {
    assert.deepEqual(timeSpentEvidence({ timespent: bad }, true), { state: 'UNAVAILABLE', seconds: null }, String(bad));
  }
  // Abbreviated items never report absence, even if the brief data happens to carry a value.
  assert.deepEqual(timeSpentEvidence({ timespent: 0 }, false), { state: 'NOT_RETRIEVED', seconds: null });
  assert.deepEqual(timeSpentEvidence({ timespent: 3600 }, false), { state: 'NOT_RETRIEVED', seconds: null });
});

test('resolution: missing UNAVAILABLE, null ABSENT, named AVAILABLE as recorded, abbreviated NOT_RETRIEVED', () => {
  assert.deepEqual(resolutionEvidence({}, true), { state: 'UNAVAILABLE', name: null });
  assert.deepEqual(resolutionEvidence({ resolution: null }, true), { state: 'ABSENT', name: null });
  assert.deepEqual(resolutionEvidence({ resolution: { name: 'Done' } }, true), { state: 'AVAILABLE', name: 'Done' });
  assert.deepEqual(resolutionEvidence({ resolution: { name: "Won't Do" } }, true), { state: 'AVAILABLE', name: "Won't Do" });
  assert.deepEqual(resolutionEvidence({ resolution: { name: '   ' } }, true), { state: 'UNAVAILABLE', name: null });
  assert.deepEqual(resolutionEvidence({ resolution: { name: 'Done' } }, false), { state: 'NOT_RETRIEVED', name: null });
});

test('abbreviated items (detailsLoaded false, e.g. when the search fails) are NOT_RETRIEVED for attachments, time spent and resolution', async () => {
  const brief = {
    id: '7001', key: 'FIXTURE-7001',
    fields: { summary: 'Brief', issuetype: { name: 'Corrective action' }, status: { name: 'Done', statusCategory: { key: 'done' } }, attachment: [], timespent: 0, resolution: { name: 'Done' } },
  };
  const item = toWorkItem(brief, false);
  assert.ok(item);
  assert.deepEqual(item.attachments, { state: 'NOT_RETRIEVED', count: null, items: [], hiddenCount: 0 });
  assert.deepEqual(item.timeSpent, { state: 'NOT_RETRIEVED', seconds: null });
  assert.deepEqual(item.resolution, { state: 'NOT_RETRIEVED', name: null });
  const cov = buildCoverage(item, true, { state: 'LOADED', count: 0 });
  assert.equal(cov.attachments.state, 'NOT_RETRIEVED');
  assert.equal(cov.timeSpent.state, 'NOT_RETRIEVED');
  assert.equal(cov.workflow.resolution.state, 'NOT_RETRIEVED');
  assert.equal(cov.deliverable.state, 'NOT_RETRIEVED');

  const t = await run({ jira: { override: (req) => (req.kind === 'search' ? { status: 503, body: null } : null) } }).promise;
  assert.ok(t.actions.length > 0 && t.related.length > 0);
  for (const row of [...t.actions, ...t.related]) {
    assert.equal(row.detailsLoaded, false);
    assert.equal(row.coverage.attachments.state, 'NOT_RETRIEVED');
    assert.equal(row.coverage.attachments.count, null);
    assert.equal(row.coverage.timeSpent.state, 'NOT_RETRIEVED');
    assert.equal(row.coverage.timeSpent.seconds, null);
    assert.equal(row.coverage.workflow.resolution.state, 'NOT_RETRIEVED');
    assert.equal(row.coverage.workflow.resolution.name, null);
    assert.equal(isQuietAction(row), false, 'unknown evidence is never folded into the quiet summary');
  }
  // FIXTURE-2 is Done per its brief; attachments are NOT_RETRIEVED, so gaps must not say none was found.
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.equal(a2.coverage.workflow.done, true);
  const gaps = coverageGaps(a2.coverage);
  assert.ok(gaps.length > 0);
  assert.ok(gaps.every((g) => !/no attachment was found/i.test(g)));
  assert.match(gaps.join(' '), /attachments could not be checked/);
});

// --- 6. Time tracking unavailable wording -------------------------------------------------------

test('time tracking unavailable shows the unavailable note, not "None logged"', async () => {
  assert.equal(fmtDuration(5400), '1h 30m');
  assert.equal(fmtDuration(30), '<1m');
  assert.equal(fmtDuration(0), '—');
  assert.equal(fmtDuration(null), '—');

  const cov = {
    workflow: { done: false, status: 'To Do', statusCategory: 'new', resolution: { state: 'ABSENT', name: null }, resolvedAt: null },
    attachments: { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 },
    timeSpent: { state: 'UNAVAILABLE', seconds: null },
    development: { state: 'ABSENT', count: 0 },
    deliverable: { state: 'ABSENT', candidateCount: 0, confirmed: false, sources: ['ATTACHMENT'] },
    verification: { state: 'NOT_ESTABLISHED' },
  };
  const timeLine = coverageLines(cov).find((l) => l.key === 'time');
  assert.ok(timeLine);
  assert.equal(timeLine.value, 'Unavailable');
  assert.match(timeLine.note ?? '', /Time tracking information unavailable/);
  assert.ok(!coverageLines(cov).some((l) => l.key === 'time' && /None logged/.test(`${l.value} ${l.note ?? ''}`)));

  // Contrast: confirmed absence and zero both read "None logged".
  for (const timeSpent of [{ state: 'ABSENT', seconds: null }, { state: 'ABSENT', seconds: 0 }]) {
    const line = coverageLines({ ...cov, timeSpent }).find((l) => l.key === 'time');
    assert.ok(line);
    assert.equal(line.value, 'None logged');
  }

  // Trail level: the standard fixtures omit timespent, so it is UNAVAILABLE, never zero.
  const t = await run().promise;
  const a1 = byKey(t.actions, 'FIXTURE-1');
  assert.deepEqual(a1.coverage.timeSpent, { state: 'UNAVAILABLE', seconds: null });
  const trailLine = coverageLines(a1.coverage).find((l) => l.key === 'time');
  assert.ok(trailLine);
  assert.match(trailLine.note ?? '', /Time tracking information unavailable/);
});

// --- 7. Development evidence independent of classification --------------------------------------

test('development evidence is independent of classification: an unclassified item is queried but stays unclassified and leaves action metrics unchanged', async () => {
  const baselineIssue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: INCIDENT.fields.issuelinks.filter((l) => !l.outwardIssue || l.outwardIssue.id !== '2001') } };
  const baseline = await run({ jira: { issue: baselineIssue, search: searchAllWith().filter((i) => i.id !== '2001') } }).promise;

  const withBug = await run({
    graph: {
      override: (_op, vars) => (vars.id === ari(2001) ? {
        status: 200,
        body: connectionBody('jiraWorkItemDevelopmentArtifacts', [
          { __typename: 'ExternalPullRequest', id: 'pr-bug-1', displayId: '#900', title: 'Bug fix PR', status: 'OPEN', url: 'https://example.invalid/pr/900' },
          { __typename: 'ExternalPullRequest', id: 'pr-bug-2', displayId: '#901', title: 'Bug fix PR 2', status: 'MERGED', url: 'https://example.invalid/pr/901' },
        ]),
      } : null),
    },
  });
  const t = await withBug.promise;
  assert.ok(withBug.graphCalls.some((c) => c.vars.id === ari(2001)), 'unclassified item is queried');
  assert.ok(!withBug.graphCalls.some((c) => c.vars.id === ari(1000)), 'the opened incident is never queried');

  const bug = byKey(t.related, 'FIXTURE-9');
  assert.ok(bug);
  assert.equal(bug.evidence.state, 'LOADED');
  assert.equal(bug.evidence.count, 2);
  assert.deepEqual(bug.coverage.development, { state: 'AVAILABLE', count: 2 });
  assert.equal(bug.followThrough, undefined, 'unclassified work never gets a follow-through classification');
  assert.ok(!t.actions.some((a) => a.key === 'FIXTURE-9'));

  for (const metric of ['actionCount', 'openCount', 'overdueCount', 'withEvidenceCount', 'evidenceUnknownCount']) {
    assert.equal(t.overview[metric], baseline.overview[metric], `${metric} is unchanged by unclassified evidence`);
  }
  assert.equal(t.overview.relatedCount, baseline.overview.relatedCount + 1);

  // Even when the unclassified item's evidence fails, action metrics are unchanged.
  const failed = await run({ graph: { override: (_op, vars) => (vars.id === ari(2001) ? { status: 500, body: null } : null) } }).promise;
  const failedBug = byKey(failed.related, 'FIXTURE-9');
  assert.ok(failedBug);
  assert.deepEqual(failedBug.coverage.development, { state: 'UNAVAILABLE', count: null });
  assert.equal(failed.overview.withEvidenceCount, baseline.overview.withEvidenceCount);
  assert.equal(failed.overview.evidenceUnknownCount, baseline.overview.evidenceUnknownCount);
});

// --- 8. Query cap ------------------------------------------------------------------------------

test(`query cap: at most ${MAX_ITEMS_WITH_EVIDENCE} Graph checks, actions first, unchecked related items are LIMITED with a warning, never ABSENT`, async () => {
  const actionCount = 3;
  const bugCount = 32;
  /** @type {any[]} */
  const children = [];
  for (let i = 0; i < actionCount; i += 1) {
    children.push(fullIssue(String(4000 + i), { summary: `Action ${i}`, issuetype: { name: 'Corrective action' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, parent: { id: '1000', key: 'FIXTURE-0' }, attachment: [], timespent: null, resolution: null }));
  }
  for (let i = 0; i < bugCount; i += 1) {
    children.push(fullIssue(String(5000 + i), { summary: `Unclassified ${i}`, issuetype: { name: 'Bug' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, parent: { id: '1000', key: 'FIXTURE-0' }, attachment: [], timespent: null, resolution: null }));
  }
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: [], subtasks: [] } };
  const { promise, graphCalls } = run({ jira: { issue, search: children } });
  const t = await promise;

  assert.equal(t.actions.length, actionCount);
  assert.equal(t.related.length, bugCount);
  assert.equal(graphCalls.length, MAX_ITEMS_WITH_EVIDENCE);
  const checkedIds = new Set(graphCalls.map((c) => c.vars.id));
  assert.equal(checkedIds.size, MAX_ITEMS_WITH_EVIDENCE, 'no item is checked twice');
  for (let i = 0; i < actionCount; i += 1) assert.ok(checkedIds.has(ari(4000 + i)), `action ${i} is prioritised`);
  for (let i = 0; i < MAX_ITEMS_WITH_EVIDENCE - actionCount; i += 1) assert.ok(checkedIds.has(ari(5000 + i)), `related ${i} checked in list order`);
  for (let i = MAX_ITEMS_WITH_EVIDENCE - actionCount; i < bugCount; i += 1) assert.ok(!checkedIds.has(ari(5000 + i)), `related ${i} is not checked`);
  assert.ok(!checkedIds.has(ari(1000)), 'the opened incident is never checked');

  const skipped = t.related.filter((r) => r.evidence.state === 'NOT_LOADED');
  assert.equal(skipped.length, bugCount - (MAX_ITEMS_WITH_EVIDENCE - actionCount));
  for (const row of skipped) {
    assert.deepEqual(row.coverage.development, { state: 'LIMITED', count: null });
    assert.notEqual(row.coverage.development.state, 'ABSENT');
    const devLine = coverageLines(row.coverage).find((l) => l.key === 'development');
    assert.ok(devLine);
    assert.equal(devLine.value, 'Not checked');
    assert.match(devLine.note ?? '', /per-load limit/);
    assert.equal(isQuietAction(row), false);
  }
  for (const row of t.related.filter((r) => r.evidence.state === 'LOADED')) {
    assert.deepEqual(row.coverage.development, { state: 'ABSENT', count: 0 });
  }
  assert.match(
    t.warnings.join(' '),
    new RegExp(`not checked for ${skipped.length} unclassified related work item\\(s\\) because the limit of ${MAX_ITEMS_WITH_EVIDENCE} checks per load was reached`),
  );
});

// --- 9. API failures never produce absence claims ----------------------------------------------

test('Graph failures produce development UNAVAILABLE (not ABSENT) for actions and related items', async () => {
  const responses = [
    () => ({ status: 500, body: null }),
    () => ({ status: 200, body: { errors: [{ message: 'Not permitted to access this resource', extensions: { code: 'NOT_PERMITTED' } }] } }),
  ];
  for (const response of responses) {
    const t = await run({ graph: { override: () => response() } }).promise;
    assert.equal(t.state, 'OK');
    assert.ok(t.actions.length > 0 && t.related.length > 0);
    for (const row of [...t.actions, ...t.related]) {
      assert.equal(row.evidence.state, 'ERROR');
      assert.deepEqual(row.coverage.development, { state: 'UNAVAILABLE', count: null });
      const devLine = coverageLines(row.coverage).find((l) => l.key === 'development');
      assert.ok(devLine);
      assert.equal(devLine.value, 'Could not load');
      assert.match(devLine.note ?? '', /not the same as none/);
      assert.equal(isQuietAction(row), false);
    }
    assert.ok(t.warnings.some((w) => /corrective action/.test(w)));
    assert.ok(t.warnings.some((w) => /unclassified related work item/.test(w)));
  }
});

test('developmentCoverage maps existing evidence states to coverage states', () => {
  assert.deepEqual(developmentCoverage({ state: 'LOADED', count: 2 }), { state: 'AVAILABLE', count: 2 });
  assert.deepEqual(developmentCoverage({ state: 'LOADED', count: 0 }), { state: 'ABSENT', count: 0 });
  assert.deepEqual(developmentCoverage({ state: 'ERROR' }), { state: 'UNAVAILABLE', count: null });
  assert.deepEqual(developmentCoverage({ state: 'NOT_LOADED' }), { state: 'LIMITED', count: null });
  assert.deepEqual(developmentCoverage({ state: 'SOMETHING_ELSE' }), { state: 'NOT_CHECKED', count: null });
});

test('coverageGaps never claims attachments are missing when they were UNAVAILABLE or NOT_RETRIEVED', () => {
  const base = {
    workflow: { done: true, status: 'Done', statusCategory: 'done', resolution: { state: 'ABSENT', name: null }, resolvedAt: null },
    attachments: { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 },
    timeSpent: { state: 'ABSENT', seconds: null },
    development: { state: 'ABSENT', count: 0 },
  };
  for (const state of ['UNAVAILABLE', 'NOT_RETRIEVED']) {
    const gaps = coverageGaps({ ...base, attachments: { ...base.attachments, state, count: null } });
    assert.deepEqual(gaps, ['Done in Jira; attachments could not be checked.']);
    assert.ok(!/no attachment was found/i.test(gaps.join(' ')));
  }
  // Confirmed absence in all three categories may say so; an unknown category blocks the combined claim.
  const allAbsent = coverageGaps({
    ...base,
    attachments: { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 },
    timeSpent: { state: 'ABSENT', seconds: null },
    development: { state: 'ABSENT', count: 0 },
  });
  assert.match(allAbsent.join(' '), /no attachment, logged time or development artifact was returned/);
  const timeUnknown = coverageGaps({
    ...base,
    attachments: { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 },
    timeSpent: { state: 'UNAVAILABLE', seconds: null },
    development: { state: 'ABSENT', count: 0 },
  });
  assert.ok(!/no attachment, logged time or development artifact was returned/.test(timeUnknown.join(' ')), 'not all categories are absent');
  assert.deepEqual(coverageGaps({ ...base, workflow: { ...base.workflow, done: false } }), [], 'gaps are for done work only');
});

test('isQuietAction is true only when not done and every category was checked and ABSENT', () => {
  const quiet = {
    workflow: { done: false, status: 'To Do', statusCategory: 'new', resolution: { state: 'ABSENT', name: null }, resolvedAt: null },
    attachments: { state: 'ABSENT', count: 0, items: [], hiddenCount: 0 },
    timeSpent: { state: 'ABSENT', seconds: null },
    development: { state: 'ABSENT', count: 0 },
  };
  assert.equal(isQuietAction({ coverage: quiet }), true);
  assert.equal(isQuietAction({ coverage: { ...quiet, workflow: { ...quiet.workflow, done: true } } }), false);
  for (const state of ['AVAILABLE', 'UNAVAILABLE', 'NOT_RETRIEVED', 'LIMITED', 'NOT_CHECKED']) {
    assert.equal(isQuietAction({ coverage: { ...quiet, attachments: { ...quiet.attachments, state } } }), false, `attachments ${state}`);
    assert.equal(isQuietAction({ coverage: { ...quiet, timeSpent: { state, seconds: null } } }), false, `timeSpent ${state}`);
    assert.equal(isQuietAction({ coverage: { ...quiet, development: { state, count: null } } }), false, `development ${state}`);
  }
  assert.equal(isQuietAction({ coverage: { ...quiet, development: { state: 'ABSENT', count: null } } }), true, 'ABSENT is about state, not count');
  assert.equal(isQuietAction({}), false, 'missing coverage is unknown, not quiet');
  assert.equal(isQuietAction(null), false);
});

// --- 10. No attachment filename in logs --------------------------------------------------------

test('no attachment filename appears in any log line, even when Jira and Graph errors are logged in the same invocation', async () => {
  const SECRET = 'secret-exec-summary-QA.pdf';
  const issue = {
    ...INCIDENT,
    fields: { ...INCIDENT.fields, attachment: [att('9001', SECRET, { content: 'https://example.invalid/rest/api/3/attachment/content/9001', mimeType: 'application/pdf', size: 42 })] },
  };
  /** @type {{ message: string, raw: string, data: any }[]} */
  const logs = [];
  const { transport: graphTransport } = fakeTransport({ override: () => ({ status: 500, body: null, traceId: 'trace-qa' }) });
  const { transport: jiraTransport } = fakeJiraTransport({
    issue,
    override: (req) => (req.kind === 'search' ? { status: 503, body: { errorMessages: ['search unavailable'] }, requestId: 'jira-qa-search' } : null),
  });
  const getTrail = createGetTrail({
    graphTransport,
    jiraTransport,
    log: (message, json) => logs.push({ message, raw: json, data: JSON.parse(json) }),
    newCorrelationId: () => 'rt-qa-correlation',
    now: () => NOW,
  });
  const result = await getTrail({ context: { cloudId: CLOUD_ID, extension: { issue: { id: '1000', key: 'FIXTURE-0' } } } });
  assert.equal(result.state, 'OK');
  assert.ok(logs.some((l) => l.message === 'RemedyTrail jira error'), 'Jira error was logged');
  assert.ok(logs.some((l) => l.message === 'RemedyTrail graph error'), 'Graph error was logged');
  const all = logs.map((l) => `${l.message}\n${l.raw}`).join('\n');
  assert.ok(!all.includes(SECRET), 'attachment filename leaked into logs');
  assert.ok(!all.includes('attachment/content/9001'));
  for (const line of logs) assert.equal(line.data.correlationId, 'rt-qa-correlation');
});

// --- 11. No attachment payload fields anywhere in the resolver result ---------------------------

test('resolver result never contains attachment content/thumbnail/self URLs, author, MIME type or size', async () => {
  const CONTENT = 'https://example.invalid/rest/api/3/attachment/content/9001-QA';
  const THUMB = 'https://example.invalid/rest/api/3/attachment/thumbnail/9001-QA';
  const SELF = 'https://example.invalid/rest/api/3/attachment/9001-QA';
  const rich = (/** @type {string} */ id, /** @type {string} */ name) => att(id, name, {
    content: CONTENT, thumbnail: THUMB, self: SELF,
    author: { accountId: 'fixture-author-9', displayName: 'Fixture Author Nine' },
    mimeType: 'application/x-secret-mime-QA', size: 987654321,
  });
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, attachment: [rich('9001', 'root-attachment-QA.pdf')] } };
  const t = await run({
    jira: {
      issue,
      search: searchAllWith({
        '1002': { attachment: [rich('9002', 'secret-exec-summary-QA.pdf')] },
        '2001': { attachment: [rich('9003', 'related-attachment-QA.pdf')] },
      }),
    },
  }).promise;
  const json = JSON.stringify(t);
  for (const forbidden of [CONTENT, THUMB, SELF, '"mimeType"', '"author"', '"size"', '/attachment/content/', 'fixture-author-9', 'Fixture Author Nine', 'application/x-secret-mime-QA', '987654321']) {
    assert.ok(!json.includes(forbidden), `resolver result leaked ${forbidden}`);
  }
  // The allowed metadata is still present.
  assert.ok(json.includes('secret-exec-summary-QA.pdf'));
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.deepEqual(a2.coverage.attachments.items[0], { id: '9002', name: 'secret-exec-summary-QA.pdf', createdAt: '2026-12-01T00:00:00.000+0000' });
  assert.deepEqual(Object.keys(a2.coverage.attachments.items[0]).sort(), ['createdAt', 'id', 'name']);
});

// --- 12. Positive everything still NOT_ESTABLISHED ---------------------------------------------

test('attachments, logged time, Done with resolution, merged PR and production deployment still yield verification NOT_ESTABLISHED and no positive fix claims', async () => {
  const t = await run({
    jira: { search: searchAllWith({ '1002': { attachment: [att('9100', 'fix-evidence-QA.pdf')], timespent: 7200, resolution: { name: 'Done' } } }) },
  }).promise;
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.equal(a2.coverage.workflow.done, true);
  assert.deepEqual(a2.coverage.workflow.resolution, { state: 'AVAILABLE', name: 'Done' });
  assert.equal(a2.coverage.attachments.state, 'AVAILABLE');
  assert.deepEqual(a2.coverage.timeSpent, { state: 'AVAILABLE', seconds: 7200 });
  assert.deepEqual(a2.coverage.development, { state: 'AVAILABLE', count: 3 });
  assert.equal(a2.evidence.signals.prMerged, true);
  assert.equal(a2.evidence.signals.productionDeploymentSucceeded, true);
  assert.deepEqual(a2.coverage.verification, { state: 'NOT_ESTABLISHED' });

  const lines = coverageLines(a2.coverage);
  const verification = lines.find((l) => l.key === 'verification');
  assert.ok(verification);
  assert.equal(verification.value, 'Not established');
  assert.equal(verification.note, VERIFICATION_NOTE);
  assert.match(VERIFICATION_NOTE, /does not establish/);

  const generated = [
    ...lines.flatMap((l) => [l.value, l.note ?? '']),
    ...coverageGaps(a2.coverage),
    coverageSummary(a2.coverage),
  ].join('\n');
  assert.doesNotMatch(generated, /\b(fixed|verified|remediated)\b/i);
  assert.doesNotMatch(generated, /verified fix/i);
  assert.match(COVERAGE_SCOPE_NOTE, /does not read descriptions, comments, work-log entries, transition history or linked pages/);

  // A resolution literally named "Fixed" is echoed as recorded (not a RemedyTrail claim) and never
  // appears in the gaps, summary or any other line.
  const withFixed = coverageLines({ ...a2.coverage, workflow: { ...a2.coverage.workflow, resolution: { state: 'AVAILABLE', name: 'Fixed' } } });
  const workflowLine = withFixed.find((l) => l.key === 'workflow');
  assert.ok(workflowLine);
  assert.equal(workflowLine.value, 'Done in Jira · Resolution: Fixed');
  assert.equal(workflowLine.note, 'Resolution shown as recorded in Jira; RemedyTrail does not interpret it.');
  const otherText = [
    ...withFixed.filter((l) => l.key !== 'workflow').flatMap((l) => [l.value, l.note ?? '']),
    ...coverageGaps(a2.coverage),
    coverageSummary(a2.coverage),
  ].join('\n');
  assert.doesNotMatch(otherText, /\b(fixed|verified|remediated)\b/i);
});

// --- 13. Existing behaviour intact --------------------------------------------------------------

test('existing classification, relationships, follow-through and overview counts are unchanged for the standard synthetic scenario', async () => {
  const t = await run().promise;
  assert.deepEqual(t.actions.map((a) => a.key).sort(), ['FIXTURE-1', 'FIXTURE-2', 'FIXTURE-3', 'FIXTURE-4']);
  assert.deepEqual(t.related.map((r) => r.key), ['FIXTURE-9']);
  const a1 = byKey(t.actions, 'FIXTURE-1');
  const a2 = byKey(t.actions, 'FIXTURE-2');
  const a3 = byKey(t.actions, 'FIXTURE-3');
  const a4 = byKey(t.actions, 'FIXTURE-4');
  assert.equal(a1.followThrough.classification, 'OVERDUE');
  assert.equal(a2.followThrough.classification, 'DELIVERED_EVIDENCE_LINKED');
  assert.equal(a3.followThrough.classification, 'NEEDS_ATTENTION');
  assert.equal(a4.followThrough.classification, 'IN_PROGRESS');
  assert.deepEqual(a1.relations, [{ kind: 'LINK', label: 'is blocked by', linkType: 'Blocks', direction: 'INWARD' }]);
  assert.deepEqual(a2.relations.map((r) => `${r.direction}:${r.label}`), ['OUTWARD:relates to', 'INWARD:is caused by']);
  assert.deepEqual(a3.relations, [{ kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null }]);
  assert.deepEqual(a4.relations, [{ kind: 'CHILD', label: 'Child', linkType: null, direction: null }]);
  assert.deepEqual(t.overview, { relatedCount: 5, directCount: 5, discoveredCount: 0, actionCount: 4, openCount: 3, overdueCount: 1, withEvidenceCount: 2, evidenceUnknownCount: 0 });
  assert.deepEqual(t.partial, { details: false, evidence: false, discovery: false });
  assert.deepEqual(t.warnings, []);
  for (const row of [...t.actions, ...t.related]) {
    assert.deepEqual(row.coverage.verification, { state: 'NOT_ESTABLISHED' });
  }
});
