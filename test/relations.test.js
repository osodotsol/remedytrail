// Relationship extraction tests over SYNTHETIC Jira REST shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectDirectRelations, mergeSearchResults, toWorkItem } from '../src/backend/relations.js';
import { FULL, INCIDENT, SEARCH_ALL } from './fixtures/synthetic-jira.js';

test('link direction: the label is the phrase from the opened issue\'s point of view', () => {
  const issue = {
    id: '1',
    fields: {
      issuelinks: [
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { id: '2', key: 'FIXTURE-2', fields: {} } },
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { id: '3', key: 'FIXTURE-3', fields: {} } },
      ],
    },
  };
  const m = collectDirectRelations(issue);
  assert.deepEqual(m.get('2')?.relations, [{ kind: 'LINK', label: 'blocks', linkType: 'Blocks', direction: 'OUTWARD' }]);
  assert.deepEqual(m.get('3')?.relations, [{ kind: 'LINK', label: 'is blocked by', linkType: 'Blocks', direction: 'INWARD' }]);
});

test('duplicates are merged with every relationship kept; self-links ignored; subtasks discovered', () => {
  const m = collectDirectRelations(INCIDENT);
  assert.deepEqual([...m.keys()].sort(), ['1001', '1002', '1003', '2001']);
  assert.ok(!m.has('1000'));
  assert.equal(m.get('1002')?.relations.length, 2);
  assert.deepEqual(m.get('1003')?.relations, [{ kind: 'SUBTASK', label: 'Subtask', linkType: null, direction: null }]);
  // Abbreviated link data: no owner/dates yet.
  assert.equal(m.get('1001')?.item.detailsLoaded, false);
  assert.equal(m.get('1001')?.item.assignee, null);
});

test('the same link reported twice is not duplicated', () => {
  const link = { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { id: '2', key: 'FIXTURE-2', fields: {} } };
  const m = collectDirectRelations({ id: '1', fields: { issuelinks: [link, link] } });
  assert.equal(m.get('2')?.relations.length, 1);
});

test('search results upgrade items to full details and add children not linked directly', () => {
  const m = collectDirectRelations(INCIDENT);
  mergeSearchResults(m, SEARCH_ALL, '1000');
  assert.equal(m.get('1001')?.item.detailsLoaded, true);
  assert.deepEqual(m.get('1001')?.item.assignee, { accountId: 'fixture-account-1', displayName: 'Fixture Owner One' });
  assert.deepEqual(m.get('1004')?.relations, [{ kind: 'CHILD', label: 'Child', linkType: null, direction: null }]);
  // A subtask found again via parent= is not given a second "child" relation.
  assert.equal(m.get('1003')?.relations.length, 1);
});

test('toWorkItem: owner, status category, dates; rejects invalid ids and keys; clips long text', () => {
  const w = toWorkItem(FULL['1002'], true);
  assert.deepEqual(w, {
    id: '1002', key: 'FIXTURE-2', summary: 'Raise pool size limit',
    issueType: { name: 'Improvement action', subtask: false },
    status: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } },
    assignee: { accountId: 'fixture-account-2', displayName: 'Fixture Owner Two' },
    dueAt: '2026-11-20', createdAt: '2026-11-10T09:00:00.000+0000', resolvedAt: '2026-11-18T12:00:00.000+0000',
    detailsLoaded: true,
    // The fixture omits resolution/attachment/timespent: requested-but-missing is UNAVAILABLE, never zero.
    resolution: { state: 'UNAVAILABLE', name: null },
    attachments: { state: 'UNAVAILABLE', count: null, items: [], hiddenCount: 0 },
    timeSpent: { state: 'UNAVAILABLE', seconds: null },
  });
  // Non-integer seconds are an unexpected format: UNAVAILABLE, never a guessed value (QA finding, M1.5).
  assert.deepEqual(toWorkItem({ id: '6', fields: { timespent: 0.5 } }, true)?.timeSpent, { state: 'UNAVAILABLE', seconds: null });
  assert.deepEqual(toWorkItem({ id: '6', fields: { timespent: 7200 } }, true)?.timeSpent, { state: 'AVAILABLE', seconds: 7200 });
  assert.equal(toWorkItem({ id: 'abc' }, true), null);
  assert.equal(toWorkItem({ id: '5', key: 'javascript:alert(1)', fields: {} }, true)?.key, null);
  assert.equal(toWorkItem({ id: '5', fields: { summary: 'x'.repeat(1000) } }, true)?.summary?.length, 255);
});
