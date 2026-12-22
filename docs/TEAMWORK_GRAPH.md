# Teamwork Graph integration

RemedyTrail **consumes** the Teamwork Graph API. For each related work item it asks Teamwork Graph
which development artifacts are linked to it, and shows them as evidence of development activity.
That evidence is never treated as proof that anything was fixed.

## Where it happens

| Step | Code |
|---|---|
| Call as the viewing user | `api.asUser().requestTeamworkGraph(query, variables, operationName)` in [src/index.js:22](../src/index.js#L22) |
| Query document | `ARTIFACTS_QUERY` (`jiraWorkItemDevelopmentArtifacts`) in [queries.js:38-53](../src/backend/queries.js#L38-L53) |
| Work item ARI | `jiraIssueAri(cloudId, issueId)` → `ari:cloud:jira:{cloudId}:issue/{id}` in [queries.js](../src/backend/queries.js) |
| Paging, error classification, sanitised diagnostics | `paginate` and `classifyGraphErrors` in [graph.js](../src/backend/graph.js) |
| Budget, ordering, concurrency, validation gate | `loadEvidence` and the evidence loop in [trail.js](../src/backend/trail.js) |
| Grouping and alias normalisation | `groupEvidence`, `withAliasedState` in [classify.js:87-119](../src/backend/classify.js#L87-L119) |
| Evidence state (`AVAILABLE` / `ABSENT` / `UNAVAILABLE` / `LIMITED`) | `buildCoverage` in [evidence.js](../src/backend/evidence.js) |
| Display (links, status lozenges, "None returned", "Could not load") | [present.js](../src/frontend/present.js), [index.jsx:215-226](../src/frontend/index.jsx#L215-L226) |
| Scopes | ten read-only `read:graph:*` scopes in [manifest.yml](../manifest.yml); see [PERMISSIONS.md](PERMISSIONS.md) |

```mermaid
sequenceDiagram
  participant T as trail.js
  participant G as graph.js (paginate)
  participant F as Forge api.asUser()
  participant TG as Teamwork Graph
  T->>T: order items: corrective actions first, then unclassified (max 30)
  loop each item, 3 at a time
    T->>G: ARTIFACTS_QUERY, id = jiraIssueAri(cloudId, issueId)
    loop up to 4 pages x 25
      G->>F: requestTeamworkGraph(query, {id, first, after}, "remedytrail_deliveryEvidence")
      F->>TG: GraphQL as the viewing user
      TG-->>G: edges { node { __typename ... } }, pageInfo
    end
    G-->>T: nodes, or GraphError
    T->>T: groupEvidence: buildState/deploymentState → state
  end
  Note over T: Document ValidationError → stop re-sending this load;<br/>affected items UNAVAILABLE, never "none"
```

## Capability matrix

Status columns:
- **Unit/schema tested** means checked locally against a schema built from the documented types.
- **Live, no artifacts** means the query succeeded on a real site and returned none.
- **Positive live** means a real artifact was returned and displayed.

| Artifact | Fields selected | Normalisation | Tests | Unit/schema tested | Live, no artifacts (dev) | Live, no artifacts (prod 2.1.0) | Positive live |
|---|---|---|---|---|---|---|---|
| Pull requests | `id displayId title status url lastUpdatedAt containerId` ([queries.js:43](../src/backend/queries.js#L43)) | `groupEvidence` → `pullRequests`; `MERGED` status → signal | graphql-query (*pull-request status… unaffected*), classify-and-queries | Yes | Yes | Yes | **Not demonstrated** |
| Commits | `id displayId message url createdAt containerId` (L44) | → `commits` | graphql-query (*each artifact type is handled independently*), classify-and-queries | Yes | Yes | Yes | **Not demonstrated** |
| Branches | `id name url lastUpdatedAt containerId` (L45) | → `branches` | same | Yes | Yes | Yes | **Not demonstrated** |
| Builds | `id displayName buildNumber buildState: state url lastUpdatedAt` (L46) | `withAliasedState(n, 'buildState')` → `state` | graphql-query (*build string state… normalised*) | Yes | Yes | Yes | **Not demonstrated** |
| Deployments | `id displayName deploymentState: state url lastUpdatedAt environment { displayName type }` (L47) | `withAliasedState(n, 'deploymentState')` → `state` | graphql-query (*deployment enum state… normalised*) | Yes | Yes | Yes | **Not demonstrated** |

`ExternalRepository` (`id name url`, L48) is also selected because the field can return it.
Designs are not selected.

"Live, no artifacts" comes from owner browser checks on SECOPS-157 and SECOPS-151 on
22 Dec 2026, which showed `Development: none returned` with no load warning. That shows the query
document is valid and executes, but the demo site has no connected development tool. **No real
pull request, commit, branch, build or deployment has yet been retrieved and displayed.** The
rendering of positive results is covered only by synthetic fixtures
([test/fixtures/synthetic-graph.js](../test/fixtures/synthetic-graph.js)).

## The FieldsConflict defect and its repair

**Symptom.** On the development build, development evidence failed for every checked item. The
panel correctly showed *Could not load*, not *none*. Teamwork Graph answered HTTP 200 with a GraphQL
`ValidationError`: *FieldsConflict … returns different types 'String' and
'ExternalDeploymentState'*, at line 9 column 59 and line 10 column 52 of the query.

**Cause.** The query selected `state` in two sibling inline fragments:
`… on ExternalBuild { … state … }` and `… on ExternalDeployment { … state … }`. According to the
Teamwork Graph type pages, `ExternalBuild.state` is a `String` and `ExternalDeployment.state` is the
`ExternalDeploymentState` enum. GraphQL's *OverlappingFieldsCanBeMerged* rule forbids one response
name with two different types, even on different object types. The whole document was therefore
rejected before execution. The same selection was present in 2.0.0.

**Repair.**
1. The query now uses response aliases `buildState: state` and `deploymentState: state`
   (`ARTIFACT_ALIASES`, [queries.js:36](../src/backend/queries.js#L36)). Every category keeps all
   its fields.
2. `groupEvidence` maps each alias back to the internal `state` property and ignores any
   unrequested raw `state` ([classify.js:87-90](../src/backend/classify.js#L87-L90)). Nothing
   downstream changed.
3. A narrow detector, `isDocumentValidationError` ([graph.js:154](../src/backend/graph.js#L154)),
   recognises a rejected document. `trail.js` then stops sending that document for the rest of the
   load (at most 3 requests already in flight). Affected items become `UNAVAILABLE` with the
   warning *"…unavailable, not absent"*. Other GraphQL, HTTP or permission errors do not trip
   this gate.

**Regression tests** ([test/graphql-query.test.js](../test/graphql-query.test.js), 14 tests). These
use the real `graphql` parser and validator and a schema built from the documented types:
- The old query reproduces FieldsConflict at exactly 9:59 and 10:52.
- The new query validates with zero errors.
- Every response name has one type.
- The field lists per category are unchanged.
- Enum and string states are normalised.
- A validation error gives `UNAVAILABLE` with at most 3 requests.
- Non-validation errors do not trip the gate.
- Zero artifacts (`ABSENT`) is distinct from an error (`UNAVAILABLE`).
- The 4-page cap holds.
- Positive evidence never becomes verified.

The schema is modelled on the documentation, not introspected from the live API.

**Live confirmation.** After the repair, development and then production 2.1.0 showed
`Development: none returned` for SECOPS-157 and SECOPS-151 instead of *Could not load* (owner
browser checks, 22 Dec 2026). Production logs have not yet been independently reviewed for this
error.

## Bounds

| Limit | Value | Where |
|---|---|---|
| Items checked per panel load | 30 (corrective actions first) | `MAX_ITEMS_WITH_EVIDENCE`, trail.js |
| Concurrent requests | 3 | `EVIDENCE_CONCURRENCY`, trail.js |
| Pages per item | 4 × 25 nodes | `EVIDENCE_MAX_PAGES`, `MAX_PAGE_SIZE` |
| Artifacts listed per item | 20 | `MAX_EVIDENCE_ITEMS`, classify.js |
| Detailed error log lines per load | 5 (+1 summary) | `MAX_GRAPH_ERROR_LOGS`, get-trail.js |

## What it does not do

- It does not write to the graph (no connector) and has no `graph:connector` module.
- It does not query designs, documents, people or teams.
- It never turns a merged pull request, successful build or deployment into "verified".
- Teamwork Graph silently omits rows the viewer or the app cannot read, so *none returned* can be
  incomplete. The panel says so.
