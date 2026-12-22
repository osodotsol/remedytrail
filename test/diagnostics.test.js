// P0.7: Teamwork Graph failures must leave a sanitised, correlatable diagnostic trail in the
// logs, while the panel still receives only the safe { state, errorKind, retryable, requestId } shape.
// All payloads here are SYNTHETIC; they mimic GraphQL error shapes, not captured live responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient, GraphError, sanitizeText, summarizeGraphErrors } from '../src/backend/graph.js';
import { createGetTrail, MAX_GRAPH_ERROR_LOGS } from '../src/backend/get-trail.js';
import { CLOUD_ID, ari, fakeTransport } from './fixtures/synthetic-graph.js';
import { fakeJiraTransport } from './fixtures/synthetic-jira.js';

const Q = 'query remedytrail_test { x }';
const OP = 'remedytrail_test';
const EVIDENCE_OP = 'remedytrail_deliveryEvidence';
const CONTEXT = { cloudId: CLOUD_ID, extension: { issue: { id: '1000', key: 'FIXTURE-0' } } };
const CORRELATION_ID = 'rt-test-correlation';

/** Run one request through a client and return the GraphError plus what onError saw. */
async function failOnce(/** @type {any} */ response) {
  /** @type {GraphError[]} */
  const reported = [];
  const client = createGraphClient(async () => {
    if (response instanceof Error) throw response;
    return response;
  }, { onError: (e) => reported.push(e) });
  /** @type {any} */
  let caught;
  await client.execute(Q, { id: `ari:cloud:jira:${CLOUD_ID}:issue/1000` }, OP).catch((e) => (caught = e));
  assert.ok(caught instanceof GraphError, 'expected a GraphError');
  assert.equal(reported.length, 1, 'onError is called exactly once per failure');
  assert.equal(reported[0], caught);
  return /** @type {GraphError & { diagnostics: import('../src/backend/graph.js').GraphDiagnostics }} */ (caught);
}

/**
 * Resolver-level harness: returns the panel result and every log line (parsed).
 * @param {{ graph?: (op: string, vars: any) => any, jira?: (req: any, call: number) => any }} [overrides]
 */
async function runGetTrail(overrides = {}) {
  /** @type {{ message: string, data: any }[]} */
  const logs = [];
  const { transport: graphTransport } = fakeTransport({ override: overrides.graph });
  const { transport: jiraTransport } = fakeJiraTransport({ override: overrides.jira });
  const getTrail = createGetTrail({ graphTransport, jiraTransport, log: (message, json) => logs.push({ message, data: JSON.parse(json) }), newCorrelationId: () => CORRELATION_ID, now: () => new Date('2026-12-18T10:00:00Z') });
  /** @type {any} union of OK / ERROR shapes; tests assert on the fields they need */
  const result = await getTrail({ context: CONTEXT });
  return { result, logs };
}

// --- graph-client diagnostics per failure type ---------------------------------------------

test('GraphQL validation error: message, code, path and locations are captured', async () => {
  const e = await failOnce({
    status: 200,
    body: {
      errors: [{
        message: "Validation error (WrongType@[jiraWorkItemHierarchy/edges/node/assignee]) : Fragment cannot be spread here as objects of type 'User' can never be of type 'AtlassianUser'",
        locations: [{ line: 14, column: 22 }],
        path: ['jiraWorkItemHierarchy', 'edges', 0, 'node', 'assignee'],
        extensions: { classification: 'ValidationError', errorType: 'ValidationError' },
      }],
      extensions: { request_id: 'req-validation-1' },
    },
  });
  assert.equal(e.kind, 'GRAPHQL');
  const d = e.diagnostics;
  assert.equal(d.operation, OP);
  assert.equal(d.status, 200);
  assert.equal(d.requestId, 'req-validation-1');
  assert.equal(d.errorCount, 1);
  assert.equal(d.partialData, false);
  assert.match(d.errors[0].message, /can never be of type 'AtlassianUser'/);
  assert.equal(d.errors[0].code, 'ValidationError');
  assert.equal(d.errors[0].classification, 'ValidationError');
  assert.deepEqual(d.errors[0].path, ['jiraWorkItemHierarchy', 'edges', 0, 'node', 'assignee']);
  assert.deepEqual(d.errors[0].locations, [{ line: 14, column: 22 }]);
});

test('NOT_PERMITTED GraphQL error keeps its code', async () => {
  const e = await failOnce({ status: 200, body: { data: null, errors: [{ message: 'Not permitted to access this resource', extensions: { code: 'NOT_PERMITTED' } }], extensions: { request_id: 'req-np' } } });
  assert.equal(e.kind, 'NOT_PERMITTED');
  assert.equal(e.diagnostics.errors[0].code, 'NOT_PERMITTED');
  assert.equal(e.diagnostics.requestId, 'req-np');
});

test('UNAUTHENTICATED GraphQL error keeps its code', async () => {
  const e = await failOnce({ status: 200, body: { errors: [{ message: 'Request is not authenticated', extensions: { code: 'UNAUTHENTICATED' } }] } });
  assert.equal(e.kind, 'UNAUTHENTICATED');
  assert.equal(e.diagnostics.errors[0].code, 'UNAUTHENTICATED');
});

test('HTTP 403 and 500 without a GraphQL body record the status and trace ID', async () => {
  const e403 = await failOnce({ status: 403, body: null, traceId: 'trace-403' });
  assert.equal(e403.kind, 'NOT_PERMITTED');
  assert.equal(e403.diagnostics.status, 403);
  assert.equal(e403.diagnostics.traceId, 'trace-403');
  assert.equal(e403.diagnostics.errorCount, 0);

  const e500 = await failOnce({ status: 500, body: null });
  assert.equal(e500.kind, 'HTTP');
  assert.equal(e500.retryable, true);
  assert.equal(e500.diagnostics.status, 500);
});

test('missing or empty data is NO_DATA with diagnostics', async () => {
  const e = await failOnce({ status: 200, body: {} });
  assert.equal(e.kind, 'NO_DATA');
  assert.equal(e.diagnostics.status, 200);

  // data present but without the expected connection (paginate)
  /** @type {GraphError[]} */
  const reported = [];
  const client = createGraphClient(async () => ({ status: 200, body: { data: {}, extensions: { request_id: 'req-empty' } } }), { onError: (x) => reported.push(x) });
  await assert.rejects(client.paginate(Q, OP, 'jiraWorkItemHierarchy', {}), (/** @type {any} */ x) => x.kind === 'NO_DATA' && x.requestId === 'req-empty' && x.diagnostics.operation === OP);
  assert.equal(reported.length, 1);
});

test('partial data with errors is still a failure and is flagged as partialData', async () => {
  const e = await failOnce({
    status: 200,
    body: { data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } }, errors: [{ message: 'Exception while fetching data (/jiraWorkItemHierarchy/edges/0/node/assignee)', path: ['jiraWorkItemHierarchy', 'edges', 0, 'node', 'assignee'], extensions: { classification: 'DataFetchingException' } }] },
  });
  assert.equal(e.kind, 'GRAPHQL');
  assert.equal(e.diagnostics.partialData, true);
  assert.equal(e.diagnostics.errors[0].classification, 'DataFetchingException');
});

test('rate limiting (HTTP 429 and GraphQL RATE_LIMITED) is retryable and logged', async () => {
  const http = await failOnce({ status: 429, body: null, traceId: 'trace-429' });
  assert.equal(http.kind, 'RATE_LIMITED');
  assert.equal(http.retryable, true);
  assert.equal(http.diagnostics.status, 429);
  const gql = await failOnce({ status: 200, body: { errors: [{ message: 'Too many requests', extensions: { code: 'RATE_LIMITED' } }] } });
  assert.equal(gql.kind, 'RATE_LIMITED');
  assert.equal(gql.diagnostics.errors[0].code, 'RATE_LIMITED');
});

test('transport exceptions record exception name and sanitised message', async () => {
  const err = new TypeError('fetch failed for user someone@example.invalid with Bearer abc.def.ghi');
  const e = await failOnce(err);
  assert.equal(e.kind, 'TRANSPORT');
  assert.equal(e.diagnostics.exception?.name, 'TypeError');
  assert.doesNotMatch(e.diagnostics.exception?.message ?? '', /someone@example\.invalid|abc\.def\.ghi/);
  assert.match(e.diagnostics.exception?.message ?? '', /fetch failed/);
});

// --- sanitisation ---------------------------------------------------------------------------

test('sanitizeText strips credentials, ARIs, emails, UUIDs, long tokens and caps length', () => {
  const raw = [
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
    'Basic dXNlcjpwYXNz',
    `id=ari:cloud:jira:${CLOUD_ID}:issue/1000`,
    'owner=person@example.invalid',
    'cloud=11111111-2222-4333-8444-555555555555',
    'account=5b10ac8d82e05b22cc7d4ef5',
    'cursor=YXJyYXljb25uZWN0aW9uOjI0OnNvbWVvcGFxdWVjdXJzb3J2YWx1ZQ==',
  ].join('\n');
  const s = sanitizeText(raw);
  for (const leaked of ['eyJhbGci', 'dXNlcjpwYXNz', CLOUD_ID, 'issue/1000', 'person@example.invalid', '11111111-2222', '5b10ac8d82e05b22cc7d4ef5', 'YXJyYXljb25uZWN0aW9u']) {
    assert.ok(!s.includes(leaked), `leaked: ${leaked} in ${s}`);
  }
  assert.ok(!s.includes('\n'));
  assert.ok(sanitizeText('x'.repeat(10) + ' '.repeat(1) + 'y '.repeat(400)).length <= 301);
});

test('summarizeGraphErrors drops unknown extension keys and caps the number of errors', () => {
  const errors = Array.from({ length: 9 }, (_, i) => ({ message: `m${i}`, extensions: { code: 'X', variables: { secret: 'value' }, data: { summary: 'Private issue text' } } }));
  const out = summarizeGraphErrors(errors);
  assert.equal(out.length, 5);
  assert.deepEqual(Object.keys(out[0]).sort(), ['classification', 'code', 'locations', 'message', 'path']);
  assert.ok(!JSON.stringify(out).includes('Private issue text'));
  assert.ok(!JSON.stringify(out).includes('secret'));
});

// --- resolver level: logging, UI shape, correlation -------------------------------------------

test('Jira failure on the opened issue: UI gets the safe shape; logs carry status, Jira message and the same request ID', async () => {
  const { result, logs } = await runGetTrail({ jira: (req) => (req.kind === 'getIssue' ? { status: 403, requestId: 'arq-403', body: { errorMessages: ['You do not have permission to browse this project'] } } : null) });
  assert.deepEqual(result, { state: 'ERROR', source: 'JIRA', errorKind: 'NOT_PERMITTED', retryable: false, requestId: 'arq-403' });
  const detail = logs.find((l) => l.message === 'RemedyTrail jira error');
  const summary = logs.find((l) => l.message === 'RemedyTrail getTrail failed');
  assert.ok(detail && summary);
  assert.equal(detail.data.correlationId, CORRELATION_ID);
  assert.equal(detail.data.source, 'JIRA');
  assert.equal(detail.data.operation, 'jira.getIssue');
  assert.equal(detail.data.status, 403);
  assert.equal(detail.data.requestId, result.requestId);
  assert.match(detail.data.errors[0].message, /permission to browse/);
  assert.equal(summary.data.requestId, result.requestId);
  assert.equal(summary.data.source, 'JIRA');
  assert.equal(summary.data.kind, 'NOT_PERMITTED');
});

test('missing Jira scope is reported as MISSING_SCOPE', async () => {
  const { result } = await runGetTrail({ jira: (req) => (req.kind === 'getIssue' ? { status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } } : null) });
  assert.equal(result.errorKind, 'MISSING_SCOPE');
  assert.equal(result.source, 'JIRA');
});

test('when no provider request ID exists, the UI shows the correlation ID that is in the logs', async () => {
  const { result, logs } = await runGetTrail({ jira: (req) => (req.kind === 'getIssue' ? { status: 500, body: null } : null) });
  assert.equal(result.errorKind, 'HTTP');
  assert.equal(result.retryable, true);
  assert.equal(result.requestId, CORRELATION_ID);
  assert.ok(logs.length >= 2);
  assert.ok(logs.every((l) => l.data.correlationId === CORRELATION_ID));
});

test('logs never contain raw variables (ARIs, cloud ID) or response data', async () => {
  const { logs } = await runGetTrail({ graph: (_op, vars) => ({ status: 200, body: { data: { jiraWorkItemDevelopmentArtifacts: { edges: [{ node: { title: 'Secret PR title' } }] } }, errors: [{ message: `Invalid value for id ${vars.id}`, extensions: { code: 'BAD_USER_INPUT', variables: vars } }] } }) });
  const text = JSON.stringify(logs);
  for (const leaked of [CLOUD_ID, 'issue/1001', 'Secret PR title', 'Checkout outage', 'Fixture Owner', '"first"']) {
    assert.ok(!text.includes(leaked), `log leaked ${leaked}`);
  }
  assert.match(text, /Invalid value for id <ari>/);
});

test('evidence failures (absorbed by buildTrail) are logged, capped per invocation, and the panel still loads', async () => {
  const { result, logs } = await runGetTrail({ graph: (op) => (op === EVIDENCE_OP ? { status: 200, body: { errors: [{ message: 'evidence broke', extensions: { code: 'INTERNAL' } }], extensions: { request_id: 'req-ev' } } } : null) });
  assert.equal(result.state, 'OK');
  assert.ok(result.actions.length > 0 && result.actions.every((/** @type {any} */ a) => a.evidence.state === 'ERROR' && a.evidence.requestId === 'req-ev'));
  // M1.5: unclassified related rows are checked too, and their failures are UNAVAILABLE, not "none".
  assert.ok(result.related.every((/** @type {any} */ r) => r.evidence.state === 'ERROR' && r.coverage.development.state === 'UNAVAILABLE'));
  const details = logs.filter((l) => l.message === 'RemedyTrail graph error');
  assert.equal(details.length, Math.min(result.actions.length + result.related.length, MAX_GRAPH_ERROR_LOGS));
  assert.ok(details.every((l) => l.data.operation === EVIDENCE_OP && l.data.correlationId === CORRELATION_ID && l.data.source === 'TEAMWORK_GRAPH'));
  assert.ok(!logs.some((l) => l.message === 'RemedyTrail getTrail failed'));
});

test('the Forge consent error (NEEDS_AUTHENTICATION_ERR) propagates so Forge can prompt the user', async () => {
  const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(runGetTrail({ jira: () => consent }), (e) => e === consent);
  await assert.rejects(runGetTrail({ graph: (_op, vars) => (vars.id === ari(1001) ? consent : null) }), (e) => e === consent);
});

test('non-Graph exceptions are logged with a sanitised exception and a correlation ID', async () => {
  /** @type {any[]} */
  const logs = [];
  const getTrail = createGetTrail({ graphTransport: async () => ({ status: 200, body: {} }), jiraTransport: async () => ({ status: 200, body: {} }), log: (m, j) => logs.push({ m, d: JSON.parse(j) }), newCorrelationId: () => CORRELATION_ID });
  // A non-numeric issue id makes jiraIssueAri throw a plain Error before any Graph call.
  const bad = { cloudId: CLOUD_ID, extension: { issue: { id: 'FIXTURE-0', key: 'FIXTURE-0' } } };
  assert.deepEqual(await getTrail({ context: bad }), { state: 'ERROR', source: null, errorKind: 'UNEXPECTED', retryable: false, requestId: CORRELATION_ID });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].m, 'RemedyTrail getTrail failed');
  assert.equal(logs[0].d.kind, 'UNEXPECTED');
  assert.equal(logs[0].d.exception.name, 'Error');
  assert.match(logs[0].d.exception.message, /numeric Jira issue id/);
});

test('missing context still returns NO_CONTEXT without logging or a correlation ID', async () => {
  /** @type {any[]} */
  const logs = [];
  const fail = async () => { throw new Error('must not be called'); };
  const getTrail = createGetTrail({ graphTransport: fail, jiraTransport: fail, log: (...a) => logs.push(a) });
  assert.deepEqual(await getTrail({ context: {} }), { state: 'ERROR', errorKind: 'NO_CONTEXT', retryable: false, requestId: null });
  assert.equal(logs.length, 0);
});

test('a throwing onError hook never changes the outcome', async () => {
  const client = createGraphClient(async () => ({ status: 403, body: null }), { onError: () => { throw new Error('logger down'); } });
  await assert.rejects(client.execute(Q, {}, OP), (/** @type {any} */ e) => e.kind === 'NOT_PERMITTED');
});
