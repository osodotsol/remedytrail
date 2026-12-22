# Architecture

RemedyTrail is one Forge app with one module and one function. It has no storage, no external
backend and no egress. All data is read on demand as the viewing user and discarded after the
response.

```mermaid
flowchart TB
  subgraph Jira["Jira Cloud issue view"]
    UI["jira:issuePanel 'RemedyTrail'<br/>UI Kit / @forge/react<br/>src/frontend/index.jsx + present.js"]
  end
  subgraph Forge["Forge function 'resolver' (nodejs24.x)"]
    R["makeResolver({ getTrail })<br/>src/index.js"]
    GT["createGetTrail<br/>get-trail.js<br/>context check, correlation ID, safe errors"]
    BT["buildTrail<br/>trail.js"]
    J["Jira client<br/>jira.js"]
    G["Graph client<br/>graph.js + queries.js"]
    REL["relations.js<br/>links, subtasks, provenance"]
    DIS["discovery.js<br/>review → incident, one hop"]
    CMP["completeness.js<br/>4 review fields"]
    CLS["classify.js + classifier-config.js<br/>candidates, follow-through"]
    EVD["evidence.js<br/>coverage states"]
  end
  JR[("Jira REST v3<br/>GET issue · GET field · POST search/jql")]
  TG[("Teamwork Graph<br/>jiraWorkItemDevelopmentArtifacts")]

  UI -- "invoke('getTrail')" --> R --> GT --> BT
  BT --> J -- "api.asUser().requestJira" --> JR
  BT --> G -- "api.asUser().requestTeamworkGraph" --> TG
  BT --> REL & DIS & CMP & CLS & EVD
  BT -- "view model" --> UI
```

## Request flow (`buildTrail`, src/backend/trail.js)

1. **Opened work item.** `GET /rest/api/3/issue/{id}` returns summary, type, status, resolution,
   assignee, due date, dates, issue links (with type and direction), subtasks, attachment metadata
   and time spent.
2. **Review only.** If the work type is a post-incident review: `GET /rest/api/3/field` locates
   *Primary incident*, *Investigation reason*, *Root cause* and *Workaround* by name. One more
   `GET issue` reads their values. Discovery picks the incident from the Primary incident field,
   or else from a linked `Incident` / `Security Incident` labelled *candidate*. It reads at most
   3 incidents and adds their links and subtasks one hop further, recording provenance.
3. **Related details.** One `POST /rest/api/3/search/jql` (`parent = … OR id in (…)`) fills owner,
   status, due date and evidence fields, at most 2 pages × 50. If it fails, rows keep the
   abbreviated link data and the result is flagged *partial*.
4. **Classify.** A row is a corrective-action candidate only if its work type is in the active
   list (defaults: Priority action, Improvement action, Corrective action). Every other row gets a
   *Why not counted* reason.
5. **Development evidence.** Teamwork Graph is queried for up to 30 rows, candidates first,
   3 at a time, 4 pages each. See [TEAMWORK_GRAPH.md](TEAMWORK_GRAPH.md).
6. **Follow-through and coverage.** Follow-through (Overdue, Needs attention, In progress, Done
   with or without evidence) comes from retrieved data only. Each row gets coverage for workflow,
   attachments, time, possible deliverable, development and verification (always *Not
   established*). See [EVIDENCE_MODEL.md](EVIDENCE_MODEL.md).
7. **Present.** `present.js` turns the view model into the flow line, remediation health,
   completeness rows, tables and evidence text. Wording rules are enforced by tests: nothing says
   *fixed*, *remediated* or *verified*.

## Bounds

| Bound | Value | Constant |
|---|---|---|
| Related items loaded | 100 | `MAX_RELATED_RECORDS`, `MAX_LINKED_IDS`; search `SEARCH_PAGE_SIZE` 50 × `MAX_SEARCH_PAGES` 2 |
| Linked incidents explored from a review | 3 | `MAX_INCIDENTS_TO_TRAVERSE` |
| Items discovered per incident | 50 | `MAX_DISCOVERED_PER_INCIDENT` |
| Discovery depth | one extra hop | discovery.js |
| Items checked in Teamwork Graph | 30 | `MAX_ITEMS_WITH_EVIDENCE` |
| Teamwork Graph concurrency and pages | 3; 4 × 25 | trail.js, graph.js |
| Attachments listed per item | 5 (file name ≤ 80 chars) | `MAX_ATTACHMENTS_LISTED` |
| Review field value shown | 280 chars | `MAX_VALUE_CHARS` |
| Error log lines per load | 5 + 1 summary | `MAX_GRAPH_ERROR_LOGS` |

**Cycles and duplicates:** the opened item and the incident are never added as their own related
work. Self-links are ignored. Rows are de-duplicated by id, and each row keeps every path that
found it.

## Failure handling

| Failure | Result |
|---|---|
| No Forge context | `ERROR` / `NO_CONTEXT`, not retryable |
| Opened item cannot be read | Whole panel shows a safe Jira error with a request ID |
| JQL search fails or is rate-limited | Rows keep link data, the panel is flagged *partial*, and a specific warning is shown. Never empty |
| One item's Teamwork Graph call fails | That item is `UNAVAILABLE` (*Could not load*), the others continue, and a warning is shown |
| Teamwork Graph rejects the query document | Stop re-sending for this load; affected items `UNAVAILABLE` with an "unavailable, not absent" warning |
| Graph or app scope consent missing | Forge `NEEDS_AUTHENTICATION` is re-thrown so Forge shows its consent prompt |
| Any error to the UI | Only `{ state, source, errorKind, retryable, requestId }`; no stack or raw message |
| Logs | Sanitised JSON: tokens, JWTs, ARIs, emails and UUIDs redacted. Never response data, variables or attachment names |

## Deliberately absent

No storage (`storage:app`), no admin page, no write calls, no egress, no scheduled triggers, no
web triggers, no Rovo or LLM. The only configuration seam, `classifierConfigProvider` in
[get-trail.js](../src/backend/get-trail.js), is not wired. See [CONFIGURATION.md](CONFIGURATION.md).
