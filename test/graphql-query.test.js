// Schema-aware validation of the Teamwork Graph development-evidence query (3.6.x FieldsConflict
// repair). Uses the real `graphql` reference implementation (16.x, installed with @forge/cli; no new
// dependency) to parse and validate ARTIFACTS_QUERY against a schema modelled on the DOCUMENTED
// Teamwork Graph object types:
//   https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/External{PullRequest,Commit,Branch,Build,Deployment,Repository}/
// The schema is NOT the live introspected schema (that needs site authentication). It reproduces the
// field types the query selects, which is what the FieldsConflict rule checks. The live return type of
// `node` is not documented; a union is used here, and the rule behaves the same for an interface.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_ALIASES, ARTIFACTS_OPERATION, ARTIFACTS_QUERY } from '../src/backend/queries.js';
import { createGraphClient, isDocumentValidationError } from '../src/backend/graph.js';
import { createJiraClient } from '../src/backend/jira.js';
import { buildTrail, MAX_ITEMS_WITH_EVIDENCE } from '../src/backend/trail.js';
import { evidenceItems, groupEvidence, summarizeEvidence } from '../src/backend/classify.js';
import { CLOUD_ID, ari, connectionBody, fakeTransport } from './fixtures/synthetic-graph.js';
import { FULL, INCIDENT, fakeJiraTransport } from './fixtures/synthetic-jira.js';

// Resolve graphql exactly as @forge/cli does (robust to npm hoisting).
const forgeCliDir = fileURLToPath(new URL('../node_modules/@forge/cli/', import.meta.url));
const { buildSchema, parse, validate } = createRequire(`${forgeCliDir}package.json`)('graphql');

const DOCUMENTED_SCHEMA = buildSchema(`
  scalar DateTime
  scalar URL
  enum ExternalPullRequestStatus { DECLINED DRAFT MERGED OPEN UNKNOWN }
  enum ExternalDeploymentState { CANCELLED FAILED IN_PROGRESS PENDING ROLLED_BACK SUCCESSFUL UNKNOWN }
  enum ExternalEnvironmentType { DEVELOPMENT PRODUCTION STAGING TESTING UNMAPPED }
  type ExternalEnvironment { id: ID! displayName: String type: ExternalEnvironmentType }
  type ExternalPullRequest { id: ID! displayId: ID displayName: String title: String status: ExternalPullRequestStatus url: URL lastUpdatedAt: DateTime createdAt: DateTime containerId: ID }
  type ExternalCommit { id: ID! displayId: ID displayName: String message: String url: URL createdAt: DateTime containerId: ID }
  type ExternalBranch { id: ID! name: String displayName: String url: URL lastUpdatedAt: DateTime createdAt: DateTime containerId: ID }
  type ExternalBuild { id: ID! displayName: String buildNumber: Int state: String url: URL lastUpdatedAt: DateTime createdAt: DateTime containerId: ID }
  type ExternalDeployment { id: ID! displayName: String state: ExternalDeploymentState url: URL lastUpdatedAt: DateTime createdAt: DateTime containerId: ID environment: ExternalEnvironment }
  type ExternalRepository { id: ID! name: String displayName: String url: URL lastUpdatedAt: DateTime }
  type ExternalDesign { id: ID! }
  union DevelopmentArtifact = ExternalPullRequest | ExternalCommit | ExternalBranch | ExternalBuild | ExternalDeployment | ExternalRepository | ExternalDesign
  type DevelopmentArtifactEdge { node: DevelopmentArtifact }
  type PageInfo { hasNextPage: Boolean! endCursor: String }
  type DevelopmentArtifactConnection { edges: [DevelopmentArtifactEdge] pageInfo: PageInfo! }
  type Query { jiraWorkItemDevelopmentArtifacts(id: ID!, first: Int, after: String): DevelopmentArtifactConnection }
`);

/** The 3.6.0 query as deployed (both fields selected under the response name `state`). */
const QUERY_3_6_0 = `query remedytrail_deliveryEvidence($id: ID!, $first: Int, $after: String) {
  jiraWorkItemDevelopmentArtifacts(id: $id, first: $first, after: $after) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest { id displayId title status url lastUpdatedAt containerId }
        ... on ExternalCommit { id displayId message url createdAt containerId }
        ... on ExternalBranch { id name url lastUpdatedAt containerId }
        ... on ExternalBuild { id displayName buildNumber state url lastUpdatedAt }
        ... on ExternalDeployment { id displayName state url lastUpdatedAt environment { displayName type } }
        ... on ExternalRepository { id name url }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const NOW = new Date('2026-12-18T10:00:00Z');

// --- 1. No incompatible response-name conflicts --------------------------------------------------

test('regression guard: the validator reproduces the live 3.6.0 FieldsConflict on `state` at the logged locations', () => {
  const errors = validate(DOCUMENTED_SCHEMA, parse(QUERY_3_6_0));
  assert.equal(errors.length, 1, errors.map((e) => e.message).join('\n'));
  assert.match(errors[0].message, /"state" conflict because they return conflicting types "String" and "ExternalDeploymentState"/);
  // Same locations as the live Forge log: line 9 col 59 (ExternalBuild) and line 10 col 52 (ExternalDeployment).
  assert.deepEqual(errors[0].locations?.map((l) => [l.line, l.column]), [[9, 59], [10, 52]]);
});

test('ARTIFACTS_QUERY parses and validates with zero errors against the documented schema', () => {
  const errors = validate(DOCUMENTED_SCHEMA, parse(ARTIFACTS_QUERY));
  assert.deepEqual(errors.map((e) => e.message), []);
});

test('every response name inside `node` has one type across all artifact fragments', () => {
  const doc = parse(ARTIFACTS_QUERY);
  /** @type {Map<string, Set<string>>} */
  const typesByResponseName = new Map();
  const typeMap = DOCUMENTED_SCHEMA.getTypeMap();
  /** @param {any} sel @param {string} parent */
  const visit = (sel, parent) => {
    for (const s of sel.selections) {
      if (s.kind === 'InlineFragment') visit(s.selectionSet, s.typeCondition.name.value);
      else if (s.kind === 'Field' && s.name.value !== '__typename') {
        const field = /** @type {any} */ (typeMap[parent]).getFields()[s.name.value];
        const responseName = s.alias?.value ?? s.name.value;
        if (!typesByResponseName.has(responseName)) typesByResponseName.set(responseName, new Set());
        typesByResponseName.get(responseName)?.add(String(field.type));
      }
    }
  };
  const op = /** @type {any} */ (doc.definitions[0]);
  const node = op.selectionSet.selections[0].selectionSet.selections.find((/** @type {any} */ s) => s.name.value === 'edges').selectionSet.selections[0];
  visit(node.selectionSet, 'DevelopmentArtifact');
  for (const [name, types] of typesByResponseName) assert.equal(types.size, 1, `${name}: ${[...types].join(' vs ')}`);
  assert.deepEqual([...(typesByResponseName.get('buildState') ?? [])], ['String']);
  assert.deepEqual([...(typesByResponseName.get('deploymentState') ?? [])], ['ExternalDeploymentState']);
  assert.equal(typesByResponseName.has('state'), false, 'no unaliased `state` remains');
});

test('every artifact category is still selected, with the same fields as before (no category removed)', () => {
  const doc = parse(ARTIFACTS_QUERY);
  const op = /** @type {any} */ (doc.definitions[0]);
  assert.equal(op.name.value, ARTIFACTS_OPERATION);
  const node = op.selectionSet.selections[0].selectionSet.selections[0].selectionSet.selections[0];
  /** @type {Record<string, string[]>} */
  const byType = {};
  for (const f of node.selectionSet.selections.filter((/** @type {any} */ s) => s.kind === 'InlineFragment')) {
    byType[f.typeCondition.name.value] = f.selectionSet.selections.map((/** @type {any} */ s) => (s.alias ? `${s.alias.value}:${s.name.value}` : s.name.value));
  }
  assert.deepEqual(byType, {
    ExternalPullRequest: ['id', 'displayId', 'title', 'status', 'url', 'lastUpdatedAt', 'containerId'],
    ExternalCommit: ['id', 'displayId', 'message', 'url', 'createdAt', 'containerId'],
    ExternalBranch: ['id', 'name', 'url', 'lastUpdatedAt', 'containerId'],
    ExternalBuild: ['id', 'displayName', 'buildNumber', `${ARTIFACT_ALIASES.buildState}:state`, 'url', 'lastUpdatedAt'],
    ExternalDeployment: ['id', 'displayName', `${ARTIFACT_ALIASES.deploymentState}:state`, 'url', 'lastUpdatedAt', 'environment'],
    ExternalRepository: ['id', 'name', 'url'],
  });
});

// --- 2-5. Normalisation of aliased enum / string states; every type handled independently -------

test('deployment enum state and build string state are normalised from their aliases to `state`', () => {
  const g = groupEvidence([
    { __typename: 'ExternalBuild', id: 'b1', buildState: 'SUCCESSFUL' },
    { __typename: 'ExternalBuild', id: 'b2', buildState: 'in_progress' }, // free-text String, kept as returned
    { __typename: 'ExternalDeployment', id: 'd1', deploymentState: 'ROLLED_BACK', environment: { type: 'PRODUCTION' } },
    { __typename: 'ExternalDeployment', id: 'd2', deploymentState: null },
  ]);
  assert.deepEqual(g.builds.map((b) => [b.id, b.state]), [['b1', 'SUCCESSFUL'], ['b2', 'in_progress']]);
  assert.deepEqual(g.deployments.map((d) => [d.id, d.state]), [['d1', 'ROLLED_BACK'], ['d2', null]]);
  for (const n of [...g.builds, ...g.deployments]) {
    assert.ok(!('buildState' in n) && !('deploymentState' in n), 'aliases do not leak past normalisation');
  }
  // An unaliased `state` is never requested, so it is ignored rather than trusted.
  assert.equal(groupEvidence([{ __typename: 'ExternalDeployment', id: 'd3', state: 'SUCCESSFUL' }]).deployments[0].state, null);
});

test('pull-request status (enum) and commit/branch fields are unaffected by the aliasing', () => {
  const g = groupEvidence([
    { __typename: 'ExternalPullRequest', id: 'p1', status: 'MERGED', title: 'PR', displayId: '#1', url: 'https://example.invalid/p/1', containerId: 'r1' },
    { __typename: 'ExternalCommit', id: 'c1', message: 'fix: x\n\nbody', displayId: 'abc', url: 'https://example.invalid/c/1', containerId: 'r1' },
    { __typename: 'ExternalBranch', id: 'br1', name: 'feature/x', url: 'https://example.invalid/b/1', containerId: 'r1' },
    { __typename: 'ExternalRepository', id: 'r1', name: 'svc', url: 'https://example.invalid/r' },
  ]);
  assert.equal(g.pullRequests[0].status, 'MERGED');
  const { items } = evidenceItems(g);
  assert.deepEqual(items.map((i) => [i.type, i.title, i.status]), [['PULL_REQUEST', 'PR', 'MERGED'], ['COMMIT', 'fix: x', null], ['BRANCH', 'feature/x', null]]);
});

test('each artifact type is handled independently: any single type alone is grouped, counted and summarised', () => {
  const one = {
    ExternalPullRequest: [{ __typename: 'ExternalPullRequest', id: 'p', status: 'OPEN' }, 'pullRequests', '1 pull request'],
    ExternalCommit: [{ __typename: 'ExternalCommit', id: 'c' }, 'commits', '1 commit'],
    ExternalBranch: [{ __typename: 'ExternalBranch', id: 'b' }, 'branches', '1 branch'],
    ExternalBuild: [{ __typename: 'ExternalBuild', id: 'u', buildState: 'FAILED' }, 'builds', '1 build'],
    ExternalDeployment: [{ __typename: 'ExternalDeployment', id: 'd', deploymentState: 'SUCCESSFUL', environment: { type: 'PRODUCTION' } }, 'deployments', '1 deployment (1 successful to a production environment)'],
  };
  for (const [type, entry] of Object.entries(one)) {
    const [node, group, summary] = /** @type {[any, string, string]} */ (/** @type {unknown} */ (entry));
    const g = /** @type {any} */ (groupEvidence([node]));
    assert.equal(g[group].length, 1, type);
    for (const other of ['pullRequests', 'commits', 'branches', 'builds', 'deployments']) if (other !== group) assert.equal(g[other].length, 0, `${type} leaked into ${other}`);
    assert.equal(summarizeEvidence(g), `Linked delivery evidence: ${summary}`, type);
  }
});

// --- Trail-level behaviour -----------------------------------------------------------------------

/** @param {{ jira?: any, graph?: any }} [opts] */
function run(opts = {}) {
  const j = fakeJiraTransport(opts.jira);
  const g = fakeTransport(opts.graph);
  return { graphCalls: g.calls, promise: /** @type {Promise<any>} */ (buildTrail({ jira: createJiraClient(j.transport), graph: createGraphClient(g.transport) }, { cloudId: CLOUD_ID, issueId: '1000', now: NOW })) };
}
const byKey = (/** @type {any[]} */ rows, /** @type {string} */ key) => rows.find((r) => r.key === key);

/** The live 3.6.0 error shape (HTTP 200, GraphQL validation error, no data). */
const FIELDS_CONFLICT = {
  status: 200,
  body: {
    errors: [{
      message: "Validation error (FieldsConflict) : 'state' : returns different types 'String' and 'ExternalDeploymentState'",
      locations: [{ line: 9, column: 59 }, { line: 10, column: 52 }],
      extensions: { classification: 'ValidationError' },
    }],
  },
};

test('6. a document validation error is unavailable (ERROR), never "no evidence", and the known-invalid document is not re-sent', async () => {
  const { promise, graphCalls } = run({ graph: { override: () => FIELDS_CONFLICT } });
  const t = await promise;
  const rows = [...t.actions, ...t.related];
  assert.equal(rows.length, 5);
  for (const r of rows) {
    assert.equal(r.evidence.state, 'ERROR', r.key);
    assert.equal(r.coverage.development.state, 'UNAVAILABLE', r.key);
    assert.notEqual(r.evidence.summary, 'No linked delivery evidence found');
  }
  // At most EVIDENCE_CONCURRENCY (3) requests were already in flight; the rest were not sent.
  assert.ok(graphCalls.length <= 3, `sent ${graphCalls.length} requests`);
  assert.ok(graphCalls.length >= 1);
  assert.match(t.warnings.join(' '), /rejected RemedyTrail's development-evidence query, so it was not sent for \d+ more work item\(s\)\. Their development evidence is unavailable, not absent\./);
  assert.equal(byKey(t.actions, 'FIXTURE-2').followThrough.classification, 'DONE_EVIDENCE_UNAVAILABLE', 'done work stays "evidence unavailable"');
  assert.equal(t.overview.withEvidenceCount, 0);
  assert.equal(t.overview.evidenceUnknownCount, t.actions.length);
});

test('a non-validation GraphQL or HTTP error does NOT stop other items from being checked', async () => {
  for (const failure of [
    { status: 200, body: { errors: [{ message: 'Not permitted', extensions: { classification: 'DataFetchingException' } }] } },
    { status: 500, body: null },
    // ValidationError classification without the validation-message prefix (e.g. a variable problem) is not latched.
    { status: 200, body: { errors: [{ message: 'Variable id has an invalid value', extensions: { classification: 'ValidationError' } }] } },
  ]) {
    const { promise, graphCalls } = run({ graph: { override: (_op, vars) => (vars.id === ari(1001) ? failure : null) } });
    const t = await promise;
    assert.equal(graphCalls.length, 5, JSON.stringify(failure));
    assert.equal(byKey(t.actions, 'FIXTURE-1').evidence.state, 'ERROR');
    assert.equal(byKey(t.actions, 'FIXTURE-2').evidence.state, 'LOADED');
  }
});

test('isDocumentValidationError matches only GraphQL document validation errors', async () => {
  const client = (/** @type {any} */ res) => createGraphClient(async () => res);
  const caught = async (/** @type {any} */ res) => client(res).execute('query x { a }', {}, 'remedytrail_x').catch((e) => e);
  assert.equal(isDocumentValidationError(await caught(FIELDS_CONFLICT)), true);
  assert.equal(isDocumentValidationError(await caught({ status: 200, body: { errors: [{ message: 'Validation error (FieldUndefined) : x', extensions: { classification: 'DataFetchingException' } }] } })), false);
  assert.equal(isDocumentValidationError(await caught({ status: 500, body: null })), false);
  assert.equal(isDocumentValidationError(new Error('Validation error (FieldsConflict)')), false);
});

test('7. zero returned artifacts (ABSENT) is distinct from an execution error (UNAVAILABLE)', async () => {
  const empty = await run({ graph: { artifacts: {} } }).promise;
  const failed = await run({ graph: { override: () => ({ status: 500, body: null }) } }).promise;
  const a3e = byKey(empty.actions, 'FIXTURE-3');
  const a3f = byKey(failed.actions, 'FIXTURE-3');
  assert.deepEqual([a3e.evidence.state, a3e.coverage.development.state, a3e.evidence.summary], ['LOADED', 'ABSENT', 'No linked delivery evidence found']);
  assert.deepEqual([a3f.evidence.state, a3f.coverage.development.state, a3f.evidence.summary], ['ERROR', 'UNAVAILABLE', undefined]);
});

test('8 + 9. fixed query: unclassified work is still checked within the cap and corrective-action counts are unchanged', async () => {
  const { promise, graphCalls } = run();
  const t = await promise;
  assert.equal(graphCalls.length, 5);
  assert.ok(graphCalls.length <= MAX_ITEMS_WITH_EVIDENCE);
  assert.ok(graphCalls.every((c) => c.op === ARTIFACTS_OPERATION));
  assert.equal(byKey(t.related, 'FIXTURE-9').evidence.state, 'LOADED');
  assert.deepEqual(t.overview, { relatedCount: 5, directCount: 5, discoveredCount: 0, actionCount: 4, openCount: 3, overdueCount: 1, withEvidenceCount: 2, evidenceUnknownCount: 0 });
  // Aliased fixture states drive the same signals as before the repair.
  assert.deepEqual(byKey(t.actions, 'FIXTURE-2').evidence.signals, { jiraDone: true, prExists: true, prMerged: true, buildSucceeded: true, deploymentExists: true, deploymentSucceeded: true, productionDeploymentSucceeded: true });
});

test('10. positive development evidence never becomes verified remediation', async () => {
  const t = await run().promise;
  const a2 = byKey(t.actions, 'FIXTURE-2');
  assert.equal(a2.evidence.count, 3);
  assert.deepEqual(a2.coverage.verification, { state: 'NOT_ESTABLISHED' });
  assert.deepEqual(a2.coverage.development, { state: 'AVAILABLE', count: 3 });
  for (const r of [...t.actions, ...t.related]) assert.equal(r.coverage.verification.state, 'NOT_ESTABLISHED');
});

test('pagination over the fixed query still respects the 4-page cap per work item', async () => {
  const issue = { ...INCIDENT, fields: { ...INCIDENT.fields, issuelinks: [INCIDENT.fields.issuelinks[0]], subtasks: [] } };
  let page = 0;
  const { promise, graphCalls } = run({
    jira: { issue, search: [FULL['1001']] },
    graph: { override: () => ({ status: 200, body: connectionBody('jiraWorkItemDevelopmentArtifacts', [{ __typename: 'ExternalDeployment', id: `d-${page}`, deploymentState: 'SUCCESSFUL', environment: { type: 'STAGING' } }], { hasNextPage: true, endCursor: `c${++page}` }) }) },
  });
  const t = await promise;
  assert.equal(graphCalls.length, 4);
  const a1 = byKey(t.actions, 'FIXTURE-1');
  assert.equal(a1.evidence.truncated, true);
  assert.equal(a1.evidence.counts.deployments, 4);
  assert.deepEqual(a1.evidence.items.map((/** @type {any} */ i) => i.status), ['SUCCESSFUL', 'SUCCESSFUL', 'SUCCESSFUL', 'SUCCESSFUL']);
});
