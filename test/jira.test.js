// Jira REST client tests over a SYNTHETIC transport (no network, no live Jira).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiraClient, EVIDENCE_FIELDS, ISSUE_FIELDS, JiraError, MAX_SEARCH_PAGES, RELATED_FIELDS, SEARCH_PAGE_SIZE } from '../src/backend/jira.js';
import { INCIDENT, fakeJiraTransport } from './fixtures/synthetic-jira.js';

/** @param {(req: any, call: number) => any} respond */
function client(respond) {
  /** @type {any[]} */
  const calls = [];
  /** @type {JiraError[]} */
  const reported = [];
  const jira = createJiraClient(async (req) => {
    calls.push(req);
    const r = respond(req, calls.length);
    if (r instanceof Error) throw r;
    return r;
  }, { onError: (e) => reported.push(e) });
  return { jira, calls, reported };
}

test('getIssue requests the opened work item by numeric id with the needed fields only', async () => {
  const { transport, calls } = fakeJiraTransport();
  const issue = await createJiraClient(transport).getIssue('1000');
  assert.equal(issue.key, 'FIXTURE-0');
  assert.deepEqual(calls, [{ kind: 'getIssue', issueId: '1000', fields: ISSUE_FIELDS }]);
  for (const f of ['summary', 'issuetype', 'status', 'assignee', 'duedate', 'created', 'resolutiondate', 'issuelinks', 'subtasks']) assert.ok(ISSUE_FIELDS.includes(f), f);
  assert.ok(!ISSUE_FIELDS.includes('description'), 'descriptions are never requested');
  // Keys are accepted (a Primary incident field may hold only a key); anything else is rejected.
  await assert.rejects(createJiraClient(transport).getIssue('1000 OR 1=1'), /numeric Jira issue id or issue key/);
  await assert.rejects(createJiraClient(transport).getIssue('../../myself'), /numeric Jira issue id or issue key/);
  await assert.rejects(createJiraClient(transport).getIssue('1000', ['summary,description']), /Invalid Jira field list/);
});

test('getFields reads id, name, custom and schema type only, and rejects a non-list body', async () => {
  const { transport, calls } = fakeJiraTransport({ fields: [{ id: 'customfield_10050', name: 'Primary incident', custom: true, schema: { type: 'any' } }, { id: 'customfield_10061', name: 'Root cause', custom: true }] });
  const fields = await createJiraClient(transport).getFields();
  assert.deepEqual(calls, [{ kind: 'fields' }]);
  assert.ok(fields.some((f) => f.id === 'customfield_10050' && f.name === 'Primary incident' && f.custom && f.schemaType === 'any'));
  // A field without schema.type reports null, never a guessed type.
  assert.equal(fields.find((f) => f.id === 'customfield_10061')?.schemaType, null);
  assert.ok(fields.every((f) => Object.keys(f).join() === 'id,name,custom,schemaType'));
  const bad = fakeJiraTransport({ override: () => ({ status: 200, body: { not: 'a list' } }) });
  await assert.rejects(createJiraClient(bad.transport).getFields(), (/** @type {any} */ e) => e.kind === 'NO_DATA');
});

test('HTTP errors map to safe kinds (permission, missing scope, not found, rate limit, server)', async () => {
  /** @type {Array<[any, string, boolean]>} */
  const cases = [
    [{ status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } }, 'MISSING_SCOPE', false],
    [{ status: 403, body: { errorMessages: ['OAuth 2.0 token scope does not include read:jira-work'] } }, 'MISSING_SCOPE', false],
    [{ status: 401, body: {} }, 'UNAUTHENTICATED', false],
    [{ status: 403, body: { errorMessages: ['You do not have permission'] } }, 'NOT_PERMITTED', false],
    [{ status: 404, body: { errorMessages: ['Issue does not exist or you do not have permission to see it.'] } }, 'NOT_FOUND', false],
    [{ status: 429, body: null }, 'RATE_LIMITED', true],
    [{ status: 400, body: { errorMessages: ['bad jql'] } }, 'BAD_REQUEST', false],
    [{ status: 500, body: null }, 'HTTP', true],
    [{ status: 200, body: null }, 'NO_DATA', false],
  ];
  for (const [res, kind, retryable] of cases) {
    const { jira, reported } = client(() => ({ ...res, requestId: 'arq-1' }));
    await assert.rejects(jira.getIssue('1000'), (/** @type {any} */ e) => e instanceof JiraError && e.kind === kind && e.retryable === retryable && e.requestId === 'arq-1', `${kind}`);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].diagnostics?.operation, 'jira.getIssue');
  }
});

test('transport exceptions are TRANSPORT (retryable); the Forge consent error passes through untouched', async () => {
  const { jira } = client(() => new TypeError('socket hang up'));
  await assert.rejects(jira.getIssue('1000'), (/** @type {any} */ e) => e.kind === 'TRANSPORT' && e.retryable);

  const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  const { jira: j2, reported } = client(() => consent);
  await assert.rejects(j2.getIssue('1000'), (e) => e === consent);
  assert.equal(reported.length, 0);
});

test('searchRelated builds bounded JQL from numeric ids only (no injection), with the related fields', async () => {
  const { jira, calls } = client(() => ({ status: 200, body: { issues: [], isLast: true } }));
  await jira.searchRelated({ parentId: '1000', ids: ['1001', '1002', '1001', '1) OR project = SECRET', 'FIXTURE-9'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'search');
  assert.equal(calls[0].body.jql, 'parent = 1000 OR id in (1001,1002) ORDER BY created ASC');
  assert.equal(calls[0].body.maxResults, SEARCH_PAGE_SIZE);
  assert.ok(calls[0].body.fields.includes('assignee') && calls[0].body.fields.includes('duedate') && calls[0].body.fields.includes('parent'));
  assert.ok(!calls[0].body.fields.includes('description'));

  const { jira: j2, calls: c2 } = client(() => ({ status: 200, body: { issues: [], isLast: true } }));
  await j2.searchRelated({ parentId: '1000', ids: [] });
  assert.equal(c2[0].body.jql, 'parent = 1000 ORDER BY created ASC');
  await assert.rejects(j2.searchRelated({ parentId: '1000 OR 1=1', ids: [] }), /numeric parent/);
});

test('searchRelated follows nextPageToken, stops on isLast, and caps pages (truncated)', async () => {
  const page = (/** @type {number} */ n, /** @type {boolean} */ last) => ({ status: 200, body: { issues: [{ id: String(5000 + n), key: `FIXTURE-${n}`, fields: {} }], isLast: last, nextPageToken: last ? undefined : `tok-${n}` } });
  const { jira, calls } = client((_req, call) => page(call, call === 2));
  const r = await jira.searchRelated({ parentId: '1000', ids: ['1001'] });
  assert.equal(r.issues.length, 2);
  assert.equal(r.truncated, false);
  assert.equal(calls[1].body.nextPageToken, 'tok-1');

  const { jira: j2, calls: c2 } = client((_req, call) => page(call, false));
  const r2 = await j2.searchRelated({ parentId: '1000', ids: ['1001'] });
  assert.equal(c2.length, MAX_SEARCH_PAGES);
  assert.equal(r2.truncated, true);

  // A token that does not advance must not loop.
  const { jira: j3, calls: c3 } = client(() => ({ status: 200, body: { issues: [], isLast: false, nextPageToken: 'same' } }));
  await j3.searchRelated({ parentId: '1000', ids: [] });
  assert.ok(c3.length <= MAX_SEARCH_PAGES);
});

test('fixture sanity: the synthetic incident has inward and outward links and a subtask', () => {
  const links = INCIDENT.fields.issuelinks;
  assert.ok(links.some((l) => 'inwardIssue' in l) && links.some((l) => 'outwardIssue' in l));
  assert.equal(INCIDENT.fields.subtasks.length, 1);
});

test('evidence coverage fields are requested for issues and related items, without heavy/unneeded fields', async () => {
  assert.deepEqual([...EVIDENCE_FIELDS].sort(), ['attachment', 'resolution', 'timespent']);
  for (const list of [ISSUE_FIELDS, RELATED_FIELDS]) {
    for (const f of ['attachment', 'timespent', 'resolution']) assert.ok(list.includes(f), `missing ${f}`);
    for (const f of ['description', 'comment', 'worklog', 'changelog']) assert.ok(!list.includes(f), `unexpected ${f}`);
  }
  const { transport, calls } = fakeJiraTransport();
  const jira = createJiraClient(transport);
  await jira.getIssue('1000');
  await jira.searchRelated({ parentId: '1000', ids: ['1001'] });
  assert.deepEqual(calls[0].fields, ISSUE_FIELDS);
  assert.deepEqual(calls[1].body.fields, RELATED_FIELDS);
  for (const f of ['attachment', 'timespent', 'resolution']) assert.ok(calls[1].body.fields.includes(f), f);
  for (const f of ['description', 'comment', 'worklog', 'changelog']) assert.ok(!calls[1].body.fields.includes(f), f);
});
