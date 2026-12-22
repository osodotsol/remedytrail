# RemedyTrail — permission and access limitation notice

This notice states exactly what RemedyTrail can read, who can see it, and what it does not claim.
It applies to every installation (owner, judge, or customer).

## What RemedyTrail is

A read-only Jira issue panel built on Atlassian Forge. It lists related work, classifies
corrective-action candidates, shows delivery evidence from Teamwork Graph, and (on post-incident
reviews) shows a four-field documentation completeness checklist.

## What it can access

- **Jira REST, as the viewing user** (`api.asUser()`), scope `read:jira-work`:
  `GET /rest/api/3/issue/{id}`, `GET /rest/api/3/field`, and the read-only JQL search
  `POST /rest/api/3/search/jql`.
- **Teamwork Graph, as the viewing user** (`api.asUser()`), read-only scopes:
  `read:graph:issue:jira`, `read:graph:issue-status:jira`, `read:graph:user:atlassian`,
  `read:graph:pull-request:external`, `read:graph:commit:external`,
  `read:graph:branch:external`, `read:graph:build:external`, `read:graph:deployment:external`,
  `read:graph:repository:external`, `read:graph:design:external`.

It requests **no** write, admin, storage (`storage:app`), or external-egress scopes. It never
creates, edits, comments on, transitions or links Jira work items. It stores no application data.

## Access limitations

- **Opening the panel requires Edit Issues permission (documented Forge behaviour).** Per the
  Forge `jira:issuePanel` reference, "Only users with permission to edit the Jira issue can see
  the configured button." Users also need **Browse projects** permission to view the issue at all.
  The panel works in the **new Jira issue view**, not the old issue view. Jira administrators can
  use **Show for all work items** from the issue panel menu.
- **Everything shown is filtered by the viewing user's permissions.** Cross-project links,
  subtasks, children and the incident hop appear only when the viewer can browse them. Jira issue
  security levels apply. RemedyTrail never elevates access.
- **Unavailable is never shown as empty.** Inaccessible or failed reads are labelled as such.
- **Teamwork Graph is silently filtered and is a Forge Preview feature.** Items the viewer or the
  app cannot read are omitted without an error, so "No linked delivery evidence found" is not
  proof that no development work exists. Teamwork Graph schemas may change with a one-month
  deprecation notice.
- **No persisted administrator configuration.** Corrective-action work types are the documented
  defaults (`Priority action`, `Improvement action`, `Corrective action`) unless a validated
  configuration is supplied; there is no settings page or saved configuration. See
  [CONFIGURATION.md](CONFIGURATION.md).
- **Subtasks are not automatically corrective actions.** A subtask counts only when its work type
  is in the active list.
- **Documentation completeness does not prove technical remediation.** Delivery evidence (pull
  requests, builds, deployments) is evidence of activity, not proof that the incident cause is
  remediated in production. The panel never says an incident is fixed.

## Installation prerequisites (summary)

| Requirement | Why |
|---|---|
| Jira Cloud site (new issue view) | The panel is a `jira:issuePanel` module. |
| **Site administrator** to install | Forge apps are installed by a site admin (or installed by the app owner on a site where they are admin). |
| **Organization administrator** consent | Required to grant the Teamwork Graph scopes when installing or configuring the app. |
| An installation link from the app owner, or CLI install by a contributor | Required when the app's distribution status is not "Not sharing". |
| Browse projects + Edit issues on the project | To see the issue and the RemedyTrail panel button. |

## Privacy and logging

- Diagnostic logs contain only sanitised operation names, HTTP status, request/trace IDs and
  error classifications; tokens, ARIs, emails, UUIDs and long identifiers are redacted.
- PIR field values are shown in the panel and are never written to logs or warnings.
- No personal information is stored by the app.
