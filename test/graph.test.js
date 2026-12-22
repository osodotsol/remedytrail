import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient, GraphError, MAX_PAGE_SIZE } from '../src/backend/graph.js';
import { connectionBody } from './fixtures/synthetic-graph.js';

const Q = 'query remedytrail_test { x }';
const OP = 'remedytrail_test';

/** @param {any[]} responses */
function scripted(responses) {
  /** @type {any[]} */
  const calls = [];
  /** @type {import("../src/backend/graph.js").Transport} */
  const transport = async (_q, vars, op) => {
    calls.push({ vars, op });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  return { client: createGraphClient(transport), calls };
}

/** @param {Promise<unknown>} promise @param {string} kind */
async function expectKind(promise, kind) {
  await assert.rejects(promise, (err) => err instanceof GraphError && err.kind === kind);
}

test('HTTP 200 with an operation-name error is a failure, not empty data', async () => {
  const { client } = scripted([{ status: 200, body: { data: null, errors: [{ message: 'You must set an operation name of the shape [company]_[operation]', extensions: { classification: 'DataFetchingException' } }], extensions: { request_id: 'req-1' } } }]);
  await assert.rejects(client.execute(Q, {}, OP), (/** @type {any} */ e) => e.kind === 'OPERATION_NAME' && e.requestId === 'req-1' && !e.retryable);
});

test('"not permitted to query this organization" maps to NOT_PERMITTED', async () => {
  const { client } = scripted([{ status: 200, body: { errors: [{ message: 'User is not permitted to query this organization', extensions: { classification: 'ValidationError' } }] } }]);
  await expectKind(client.execute(Q, {}, OP), 'NOT_PERMITTED');
});

test('rate limiting is retryable', async () => {
  const { client } = scripted([{ status: 200, body: { errors: [{ message: 'RATE_LIMIT_EXCEEDED' }] } }]);
  await assert.rejects(client.execute(Q, {}, OP), (/** @type {any} */ e) => e.kind === 'RATE_LIMITED' && e.retryable);
});

test('UNAUTHENTICATED, HTTP 403, HTTP 500, missing data and thrown transport errors are all failures', async () => {
  const { client } = scripted([
    { status: 200, body: { errors: [{ message: 'Auth category: UNAUTHENTICATED is not allowed in service graph_store' }] } },
    { status: 403, body: {} },
    { status: 500, body: {} },
    { status: 200, body: { data: null } },
    new Error('socket hang up'),
  ]);
  await expectKind(client.execute(Q, {}, OP), 'UNAUTHENTICATED');
  await expectKind(client.execute(Q, {}, OP), 'NOT_PERMITTED');
  await assert.rejects(client.execute(Q, {}, OP), (/** @type {any} */ e) => e.kind === 'HTTP' && e.retryable);
  await expectKind(client.execute(Q, {}, OP), 'NO_DATA');
  await expectKind(client.execute(Q, {}, OP), 'TRANSPORT');
});

test('partial data with errors is treated as a failure', async () => {
  const { client } = scripted([{ status: 200, body: { data: { f: { edges: [] } }, errors: [{ message: 'boom' }] } }]);
  await expectKind(client.execute(Q, {}, OP), 'GRAPHQL');
});

test('pagination follows hasNextPage even after a short page, and sends first<=25', async () => {
  const { client, calls } = scripted([
    { status: 200, body: connectionBody('f', [{ id: 'a' }], { hasNextPage: true, endCursor: 'c1' }) },
    { status: 200, body: connectionBody('f', [{ id: 'b' }, { id: 'c' }], { hasNextPage: false, endCursor: 'c2' }) },
  ]);
  const r = await client.paginate(Q, OP, 'f', { id: 'x' });
  assert.deepEqual(r.nodes.map((n) => n.id), ['a', 'b', 'c']);
  assert.equal(r.truncated, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].vars.first, MAX_PAGE_SIZE);
  assert.equal(calls[0].vars.after, null);
  assert.equal(calls[1].vars.after, 'c1');
  assert.ok(calls.every((c) => c.vars.first <= 25 && c.op === OP));
});

test('pagination stops (truncated) when the cursor does not advance or maxPages is reached', async () => {
  const stuck = scripted([
    { status: 200, body: connectionBody('f', [{ id: 'a' }], { hasNextPage: true, endCursor: 'same' }) },
    { status: 200, body: connectionBody('f', [{ id: 'b' }], { hasNextPage: true, endCursor: 'same' }) },
  ]);
  const r1 = await stuck.client.paginate(Q, OP, 'f', {});
  assert.equal(r1.truncated, true);
  assert.equal(stuck.calls.length, 2);

  const many = Array.from({ length: 5 }, (_, i) => ({ status: 200, body: connectionBody('f', [{ id: String(i) }], { hasNextPage: true, endCursor: `c${i}` }) }));
  const capped = scripted(many);
  const r2 = await capped.client.paginate(Q, OP, 'f', {}, { maxPages: 3 });
  assert.equal(r2.truncated, true);
  assert.equal(r2.nodes.length, 3);
});

test('a response without the expected connection field is NO_DATA, not empty', async () => {
  const { client } = scripted([{ status: 200, body: { data: { other: {} } } }]);
  await expectKind(client.paginate(Q, OP, 'f', {}), 'NO_DATA');
});
