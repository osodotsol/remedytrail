/**
 * Forge backend entry point. One read-only resolver: `getTrail`.
 *
 * Both data sources are called as the *current user*, so everything shown is filtered by what
 * the person viewing the panel may see:
 *  - Jira REST via api.asUser().requestJira (scope read:jira-work): work item, links, subtasks.
 *  - Teamwork Graph via api.asUser().requestTeamworkGraph (exists only on asUser() in
 *    @forge/api 8.6.1): development evidence.
 */
// Named import on purpose. package.json has "type": "module", so Node and the Forge bundler
// (webpack strict ESM) both resolve a *default* import of this CommonJS package to its whole
// module.exports ({ default, makeResolver }), not the Resolver class. `new Resolver()` then
// threw "out_namespaceObject is not a constructor" at startup. makeResolver is a documented
// named export and does new Resolver() + define() + getDefinitions() internally.
import { makeResolver } from '@forge/resolver';
import api, { route } from '@forge/api';
import { createGetTrail } from './backend/get-trail.js';

/** @type {import('./backend/graph.js').Transport} */
const forgeTransport = async (query, variables, operationName) => {
  // Signature (from @forge/api typings): requestTeamworkGraph(query, variables?, operationName?, extensions?, headers?)
  const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  // Gateway trace ID, for correlating with Atlassian support. Only this one header is read.
  const traceId = res.headers?.get?.('atl-traceid') ?? res.headers?.get?.('x-trace-id') ?? null;
  return { status: res.status, body, traceId };
};

/**
 * Jira REST transport. Only the two read endpoints RemedyTrail uses are reachable, and every
 * path is built with the `route` tag (encodes values, rejects path manipulation).
 * @type {import('./backend/jira.js').JiraTransport}
 */
const jiraTransport = async (req) => {
  const headers = { Accept: 'application/json' };
  // All requests are GETs or the read-only JQL search; RemedyTrail never writes to Jira.
  const res = req.kind === 'getIssue'
    ? await api.asUser().requestJira(route`/rest/api/3/issue/${req.issueId}?fields=${req.fields.join(',')}`, { headers })
    : req.kind === 'fields'
      ? await api.asUser().requestJira(route`/rest/api/3/field`, { headers })
      : await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
        });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  // Jira's request ID, for correlating with Atlassian support. Only this one header is read.
  const requestId = res.headers?.get?.('x-arequestid') ?? null;
  return { status: res.status, body, requestId };
};

// getTrail logic (incl. sanitised diagnostics and correlation IDs) lives in backend/get-trail.js.
export const handler = makeResolver({ getTrail: createGetTrail({ graphTransport: forgeTransport, jiraTransport }) });
