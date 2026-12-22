# RemedyTrail evidence model

RemedyTrail reports **separate kinds of evidence** for each related work item. They are never
combined into a "verified" or "fixed" verdict. Every category says whether it is available,
confirmed absent, unavailable, not retrieved, or skipped because of a limit, so a failed or
restricted lookup is never presented as "nothing exists".

Status: **in production since version 2.1.0** (22 Dec 2026). Owner browser checks on SECOPS-157
and SECOPS-151 confirmed the evidence column, attachment and time states and the development
"none returned" state in production. Version 2.0.0 did not return this contract.

## Categories

| Category | Source (all read-only, as the viewing user) | Field on each row |
|---|---|---|
| A. Workflow | Jira `status`, `resolution`, `resolutiondate` (existing completion rule: status category *Done* or a resolution date) | `coverage.workflow` |
| B. Supporting Jira evidence | Jira `attachment` metadata, Jira `timespent` | `coverage.attachments`, `coverage.timeSpent` |
| C. Deliverable | Attachments only (no other deliverable source is retrieved). An attachment is a *possible* deliverable; it is never confirmed as the requested one. | `coverage.deliverable` |
| D. Development | Teamwork Graph `jiraWorkItemDevelopmentArtifacts` (existing query) | `coverage.development` (plus the existing `evidence` object) |
| E. Verification | Derived constant | `coverage.verification` — always `NOT_ESTABLISHED` |

## State vocabulary

| State | Meaning | Must never be shown as |
|---|---|---|
| `AVAILABLE` | Retrieved, and at least one item / a positive value was returned | proof of remediation |
| `ABSENT` | Retrieved successfully and Jira / Teamwork Graph returned none (empty list, or no time logged) | — |
| `UNAVAILABLE` | Requested, but the request failed, or the field was not returned (disabled, hidden, or no permission) | "none" / "no evidence" |
| `NOT_RETRIEVED` | RemedyTrail did not have full details for this item (abbreviated link data, or the details search failed) | "none" |
| `LIMITED` | Not checked because a per-load cap was reached | "none" |
| `NOT_CHECKED` | Not checked by design | "none" |

## Per-category rules

### A. Workflow (`coverage.workflow`)

```
{ done: boolean, status: string|null, statusCategory: string|null,
  resolution: { state: 'AVAILABLE'|'ABSENT'|'UNAVAILABLE'|'NOT_RETRIEVED', name: string|null },
  resolvedAt: string|null }
```

- `done` is the existing completion rule (unchanged): status category `done` or a resolution date.
- `resolution.name` is shown as recorded, shortened to 60 characters (for example "Done",
  "Won't Do", "Duplicate"). RemedyTrail does not interpret resolution names and does not change the
  completion rule because of them.
- `resolution` is `ABSENT` when Jira returned `null` (unresolved), `UNAVAILABLE` when the field was
  requested but not returned.

### B. Attachments (`coverage.attachments`)

```
{ state, count: number|null, items: { id: string, name: string|null, createdAt: string|null }[], hiddenCount: number }
```

- An array (even empty) → `AVAILABLE` (count > 0) or `ABSENT` (count 0).
- Field missing or not an array → `UNAVAILABLE`, `count: null`.
- Abbreviated item → `NOT_RETRIEVED`, `count: null`.
- Kept per attachment: numeric id (for de-duplication), filename clipped to 80 characters, created
  timestamp. At most 5 listed; `count` covers all. **Never kept**: content or thumbnail URLs,
  `self` URLs, author, MIME type, size, or file contents. Attachment contents are never downloaded.

### B. Time spent (`coverage.timeSpent`)

```
{ state, seconds: number|null }
```

- Positive number → `AVAILABLE`.
- `0` or `null` (Jira's value when no work is logged) → `ABSENT`. `seconds` keeps the distinction
  (`0` vs `null`).
- Field missing (time tracking disabled or hidden for the project — RemedyTrail cannot tell which),
  or any value that is not a whole, non-negative number of seconds → `UNAVAILABLE`.
- Abbreviated item → `NOT_RETRIEVED`.

### C. Deliverable (`coverage.deliverable`)

```
{ state, candidateCount: number|null, confirmed: false, sources: ['ATTACHMENT'] }
```

Mirrors the attachment state. `confirmed` is always `false`: RemedyTrail cannot tell whether an
attachment is the deliverable the work item asked for.

### D. Development (`coverage.development`)

```
{ state: 'AVAILABLE'|'ABSENT'|'UNAVAILABLE'|'LIMITED', count: number|null }
```

| Existing `evidence.state` | Development state |
|---|---|
| `LOADED`, count > 0 | `AVAILABLE` |
| `LOADED`, count 0 | `ABSENT` ("No matching development artifact was returned") |
| `ERROR` | `UNAVAILABLE` |
| `NOT_LOADED` | `LIMITED` |

Coverage (M1.5): development evidence is checked for **every related work item, not only
corrective-action candidates**, within the existing cap of **30 work items per panel load**
(4 pages × 25 artifacts each, concurrency 3). Corrective-action candidates are checked first; the
remaining budget goes to unclassified related work in list order. Checking an unclassified item
does **not** make it a corrective-action candidate and does not change any overview metric.

Overview metrics and the `partial.evidence` flag continue to describe **corrective-action
candidates only**. A development-evidence failure or skip on an unclassified row is reported as a
panel warning and as that row's `UNAVAILABLE` / `LIMITED` state, never as "none".

Query shape (FieldsConflict repair, in production since 2.1.0; see [TEAMWORK_GRAPH.md](TEAMWORK_GRAPH.md)): `ExternalBuild.state` is a `String` and `ExternalDeployment.state` is
the `ExternalDeploymentState` enum. GraphQL forbids one response name with two types in sibling
fragments, so the query requests them as `buildState: state` and `deploymentState: state`
(`queries.ARTIFACT_ALIASES`). `classify.groupEvidence` maps each alias back to `state`, so the
contract above is unchanged. If Teamwork Graph rejects the query document itself (a GraphQL
`ValidationError`), the same document is not sent again during that load. Affected items are
`ERROR` → `UNAVAILABLE`, and a panel warning says the evidence is unavailable, not absent.

## Panel wording (frontend, `src/frontend/present.js`)

- One line per category: Workflow, Attachments, Time logged, Development, Verification ("Not established").
- Follow-up notes appear for done work only: "Done in Jira, but no attachment was found…" only when
  attachments are `ABSENT`; "attachments could not be checked" when `UNAVAILABLE` / `NOT_RETRIEVED`;
  the combined "only the workflow status records completion" note only when attachments, time and
  development are all `ABSENT`.
- A candidate is folded into the one-line quiet summary only when it is not done and attachments,
  time and development are all `ABSENT`. Any unknown state gets its own evidence box.
- Positive evidence uses a neutral/informational lozenge, never the "success" appearance.

### E. Verification (`coverage.verification`)

```
{ state: 'NOT_ESTABLISHED' }
```

No combination of Done, attachments, logged time, comments or merged / deployed changes produces a
verified state.

## Not retrieved by RemedyTrail

Issue descriptions, comments, work-log entries, the changelog (transition history) and remote links
(for example Confluence pages) are **not** retrieved. The panel says so instead of implying their
absence.

## Request impact

- Jira: **no additional requests**. `attachment`, `timespent` and `resolution` are added to the
  `fields` of the existing `GET /rest/api/3/issue/{id}` and `POST /rest/api/3/search/jql` calls
  (scope `read:jira-work`, already granted). Responses are larger; Jira may return fewer issues per
  search page when more fields are requested, which the existing 2-page cap reports as
  "Only the first 100 related work items were loaded."
- Teamwork Graph: the worst case is unchanged (30 work items × 4 pages). A typical load now makes
  one extra query per unclassified related item, up to the remaining budget.
