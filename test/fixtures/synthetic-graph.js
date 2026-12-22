/**
 * SYNTHETIC TEST FIXTURES. NOT REAL DEVELOPMENT DATA.
 *
 * Teamwork Graph development-artifact nodes, shaped after the documented object types and the
 * Relay connection format from the curated-queries docs. They were NOT captured from a live site
 * (P0.8 found no artifacts on the live work item), so they prove our handling logic, not the live
 * schema. URLs use example.invalid so they can never be mistaken for real records.
 */
export const CLOUD_ID = '00000000-0000-4000-8000-000000000000';
/** Work item ARI for a synthetic numeric issue id (same format as jiraIssueAri). */
export const ari = (/** @type {number|string} */ n) => `ari:cloud:jira:${CLOUD_ID}:issue/${n}`;
export const INCIDENT_ARI = ari(1000);

/** Artifacts per work item ARI. Ids 1001-1004 match the synthetic Jira fixtures. */
export const ARTIFACTS = {
  [ari(1001)]: [
    { __typename: 'ExternalPullRequest', id: 'pr-1', displayId: '#42', title: 'Add pool alert', status: 'OPEN', url: 'https://example.invalid/pr/42', lastUpdatedAt: '2026-12-10T00:00:00Z', containerId: 'repo-1' },
    { __typename: 'ExternalRepository', id: 'repo-1', name: 'fixture-service', url: 'https://example.invalid/repo' },
    { __typename: 'ExternalCommit', id: 'c-1', displayId: 'abc1234', message: 'alert: pool saturation\n\nbody', url: 'https://example.invalid/c/abc1234', createdAt: '2026-12-09T00:00:00Z', containerId: 'repo-1' },
  ],
  [ari(1002)]: [
    { __typename: 'ExternalPullRequest', id: 'pr-2', displayId: '#40', title: 'Raise pool size', status: 'MERGED', url: 'https://example.invalid/pr/40', lastUpdatedAt: '2026-11-17T00:00:00Z', containerId: 'repo-1' },
    // Build/deployment state arrive under the query's response aliases (queries.ARTIFACT_ALIASES).
    { __typename: 'ExternalBuild', id: 'b-1', displayName: 'service CI', buildNumber: 311, buildState: 'SUCCESSFUL', url: 'https://example.invalid/b/311', lastUpdatedAt: '2026-11-17T01:00:00Z' },
    { __typename: 'ExternalDeployment', id: 'd-1', displayName: 'deploy 77', deploymentState: 'SUCCESSFUL', url: 'https://example.invalid/d/77', lastUpdatedAt: '2026-11-18T00:00:00Z', environment: { displayName: 'prod-eu', type: 'PRODUCTION' } },
    { __typename: 'ExternalDesign', id: 'design-1' },
  ],
  [ari(1003)]: [],
  [ari(1004)]: [],
};

/**
 * Wrap nodes as a one-page Relay connection response body.
 * @param {string} field
 * @param {any[]} nodes
 * @param {{ hasNextPage: boolean, endCursor: string|null }} [pageInfo]
 */
export function connectionBody(field, nodes, pageInfo = { hasNextPage: false, endCursor: null }) {
  return { data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo } } };
}

/**
 * Fake Teamwork Graph transport (development artifacts only). Records every call.
 * @param {{ artifacts?: Record<string, any[]>, override?: (op: string, vars: any) => any }} [opts]
 */
export function fakeTransport(opts = {}) {
  const artifacts = opts.artifacts ?? ARTIFACTS;
  /** @type {{ op: string, vars: any }[]} */
  const calls = [];
  /** @type {import('../../src/backend/graph.js').Transport} */
  const transport = async (_query, vars, op) => {
    calls.push({ op, vars });
    const o = opts.override?.(op, vars);
    if (o instanceof Error) throw o;
    if (o) return o;
    if (op === 'remedytrail_deliveryEvidence') {
      return { status: 200, body: connectionBody('jiraWorkItemDevelopmentArtifacts', artifacts[/** @type {any} */ (vars).id] ?? []) };
    }
    throw new Error(`unexpected operation ${op}`);
  };
  return { transport, calls };
}
