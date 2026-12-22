# RemedyTrail permissions

RemedyTrail is read-only. It requests **one classic Jira read scope** and **Teamwork Graph
read scopes**, and no write, storage, or egress scopes.

Both data sources are called **as the current user** (`api.asUser().requestJira` and
`api.asUser().requestTeamworkGraph`), so everything is filtered by what the person viewing the
panel can see, including Jira issue security levels. Installing an app with Teamwork Graph
scopes requires an **organization administrator**.

M1, M1.1–M1.5 below are internal milestone names. All of them are included in production
version **2.1.0** (22 Dec 2026), which requests the same 11 scopes as 2.0.0.

## M1 scope delta (deployed in production version 2.0.0)

| Change | Scope | Why |
|---|---|---|
| **Added** | `read:jira-work` | Required by `GET /rest/api/3/issue/{issueIdOrKey}` and `POST /rest/api/3/search/jql`. Per the Jira Cloud OpenAPI spec it is the only required scope for both (classic; granular alternatives are Beta). |
| Removed | none | |

Adding a scope means a new major version: after `forge deploy`, the installation must be upgraded
(`forge install --upgrade`) and an admin must consent to the new permission. Until then, the
deployed app keeps its old scopes and the panel shows "RemedyTrail needs an updated permission".

## Jira REST scope

| Scope | Endpoints | Why RemedyTrail needs it |
|---|---|---|
| `read:jira-work` | `GET /rest/api/3/issue/{id}` (fields: summary, issuetype, status, resolution, assignee, duedate, created, resolutiondate, issuelinks, subtasks, attachment, timespent); `POST /rest/api/3/search/jql` (`parent = <id> OR id in (<linked ids>)`) | Read the opened work item, its issue links with type and direction, its subtasks and children, and owner/status/due date of each related item. Descriptions and comments are never requested. |
| `read:jira-work` (same scope) | `GET /rest/api/3/field` (M1.1/M1.2, post-incident reviews only); `GET /rest/api/3/issue/{id}` again for the PIR field values (one request for `Primary incident`, `Investigation reason`, `Root cause`, `Workaround`) and for each linked incident (at most 3) | Locate the PIR fields by name and read their values for one-hop discovery (M1.1) and the completeness checklist (M1.2), then read the linked incident's links and subtasks. Field ids and schema types are located at runtime, never hard-coded. Scope confirmed from the Jira OpenAPI spec (classic `read:jira-work`; granular alternatives are Beta). **No scope change in M1.1 or M1.2.** |

M1.2 completeness reads only the four named PIR fields. Field values are shown in the panel and
are never written to logs or warnings; no descriptions or comments are requested.

## M1.3 classification configuration — no permission change

M1.3 adds a validated corrective-action work-type configuration model
(`src/backend/classifier-config.js`) and transparent panel wording. It adds **no scope, no
storage and no module**: the optional `classifierConfigProvider` seam is unwired, so the
documented defaults are active. Persisting an administrator-editable list would require the
`storage:app` scope (Forge KVS, billable above the free tier) plus a `jira:adminPage` module —
deliberately out of scope. See [CONFIGURATION.md](CONFIGURATION.md).

## Evidence coverage — no permission change (production 2.1.0)

M1.5 adds three Jira fields to the `fields` list of the **existing** `GET /rest/api/3/issue/{id}`
and `POST /rest/api/3/search/jql` calls: `resolution`, `attachment` (metadata only) and
`timespent`. Both endpoints need only `read:jira-work` (confirmed from the Jira Cloud OpenAPI spec),
so there is **no new scope, no new request and no new major version**. Production 2.1.0 (22 Dec 2026)
keeps exactly the 11 scopes of 2.0.0; the existing installation was upgraded and the installation
link was not regenerated.

- Attachment contents are never downloaded. Download/thumbnail/self URLs, uploader, MIME type and
  size are discarded during normalisation; only id, file name (≤80 characters) and created date are
  kept (at most 5 listed per work item).
- Development evidence (Teamwork Graph, existing scopes) is now also checked for unclassified related
  work, within the unchanged cap of 30 work items per load.
- Descriptions, comments, work-log entries, the changelog and remote links are still **not** read.
  They would also need only `read:jira-work`, but each needs one extra request per work item, so they
  are deferred. See [EVIDENCE_MODEL.md](EVIDENCE_MODEL.md).

## Teamwork Graph scopes

### Why each Teamwork Graph scope is listed

Teamwork Graph needs a scope for every object type a query starts from or returns,
including intermediate types. **A missing scope produces no error**: the rows are silently
left out and the query returns a successful, empty result. That is why the list covers
every type the two queries can return, not only the ones the panel displays.

| Scope | Object type | Why RemedyTrail needs it |
|---|---|---|
| `read:graph:issue:jira` | `JiraWorkItem` | `jiraWorkItemDevelopmentArtifacts` starts from a Jira work item ARI. |
| `read:graph:issue-status:jira` | Jira status | Was used by the P0 hierarchy query. **Candidate for removal**: M1 reads status from Jira REST. Kept until removal is verified on a live site. |
| `read:graph:user:atlassian` | `AtlassianUser` | Was used by the P0 hierarchy query (assignee). **Candidate for removal** for the same reason. |
| `read:graph:pull-request:external` | `ExternalPullRequest` | Linked pull requests (`jiraWorkItemDevelopmentArtifacts`). |
| `read:graph:commit:external` | `ExternalCommit` | Linked commits. |
| `read:graph:branch:external` | `ExternalBranch` | Linked branches. |
| `read:graph:build:external` | `ExternalBuild` | Linked builds. |
| `read:graph:deployment:external` | `ExternalDeployment` | Linked deployments and their environment. |
| `read:graph:repository:external` | `ExternalRepository` | Returned by the artifacts field alongside PRs and deployments. |
| `read:graph:design:external` | `ExternalDesign` | The artifacts field can return designs. Without the scope the result could be emptied. RemedyTrail does not display designs. |

## Uncertain points (to confirm on a live site)

- Whether `read:graph:issue-status:jira` is required for the nested `status` selection on
  `JiraWorkItem`, or is covered by `read:graph:issue:jira`. It is included to avoid silently empty data.
- Whether `read:graph:design:external` is required when designs are never selected. It is included for the same reason.
- If either proves unnecessary, remove it. Scope changes are a major version change and need
  `forge deploy` followed by `forge install --upgrade`.

## Not requested

- No `write:*` or `manage:*` scopes: RemedyTrail never creates, edits, comments on or transitions issues.
- No `storage:app`: no Forge storage or KVS.
- No external `fetch` egress, and no LLM or third-party AI services.
- No legacy `read:graph:jira`: it is a retired, product-wide Early Access scope.
