# RemedyTrail Privacy Policy

**Effective date:** December 21, 2026
**Last updated:** December 22, 2026
**Applies to:** RemedyTrail, Atlassian Forge app `ari:cloud:ecosystem::app/cc101ae0-bcb5-42ed-a732-45664f5ee261`, production version 2.0.0 and later releases (Jira Cloud issue panel). The evidence-coverage data described in sections 3.1 and 3.2 (resolution, attachment metadata, time spent, and development evidence for related work items that are not corrective-action candidates) is read only by releases that include that feature.

## 1. Summary

RemedyTrail is a read-only Jira Cloud issue panel that shows an incident's related work items, corrective-action candidates, post-incident review completeness and linked delivery evidence.

- RemedyTrail **does not store** any data. It has no database, no Forge storage (no `storage:app` scope), no cookies, no browser storage, no analytics and no telemetry.
- RemedyTrail **does not send data to the app owner or to any third party**. It has no external egress, no server of its own and no AI or LLM services.
- All Jira and Teamwork Graph requests are made **as the signed-in Jira user**, so the panel can only show what that user is already allowed to see.
- The only permissions requested are **read-only** Jira and Teamwork Graph scopes (listed in section 7).

## 2. Who is responsible

RemedyTrail is distributed as an Atlassian Forge app. It runs on Atlassian's Forge platform inside the customer's Jira Cloud site.

- The **Jira site's administrators** decide whether to install the app and control the site's Jira data.
- The **app owner (publisher)** is responsible for the app's behaviour and for this policy. Contact details are in section 11.
- **Atlassian** hosts and operates the Forge platform, Jira Cloud and Teamwork Graph, and processes data on that platform under Atlassian's own terms and privacy policy.

## 3. Data RemedyTrail accesses

RemedyTrail reads data only while a user has the panel open (on first load and when the user selects **Refresh**). It requests the following data as the viewing user:

### 3.1 Jira data (Jira REST API v3, scope `read:jira-work`)

For the work item whose panel is open:

- summary, work type, status, resolution, assignee, due date, created date, resolution date, issue links (type and direction) and subtasks;
- attachment metadata and total time spent (see "Evidence coverage" below).

For post-incident review work items only:

- the list of Jira fields (field id, name, whether it is a custom field, and schema type), used only to locate four fields by name: **Primary incident**, **Investigation reason**, **Root cause** and **Workaround**;
- the values of those four fields on the review, and the links and subtasks of at most three linked incidents found through the Primary incident field.

For related work items:

- one bounded Jira search returns summary, work type, status, resolution, assignee, due date, created date, resolution date, parent, attachment metadata and total time spent for up to 100 related items and child items.

**Evidence coverage.** For each work item above, RemedyTrail keeps only:

- **resolution:** the resolution name as recorded in Jira (for example "Done" or "Won't Do");
- **attachment metadata:** the attachment identifier, the file name (shortened to 80 characters) and the date it was attached, for at most 5 attachments per work item, plus the total number of attachments;
- **time spent:** the total logged time in seconds.

RemedyTrail **never downloads attachment contents**. Jira's response also contains other attachment details (such as download and thumbnail links, the uploader, file type and size); RemedyTrail discards them while processing the response and does not display, return or log them.

RemedyTrail **never requests issue descriptions, comments, individual work-log entries, the change history or remote links**, and never creates, edits, comments on or transitions any Jira work item.

### 3.2 Teamwork Graph data (scope: read-only Teamwork Graph scopes)

For up to 30 related work items per panel load, RemedyTrail queries the Teamwork Graph `jiraWorkItemDevelopmentArtifacts` field for the work item, using the viewing user's permissions. Corrective-action candidates are checked first; any remaining capacity is used for other related work items. The artifact types it requests are:

- pull requests (id, display id, title, status, URL, last-updated date, container id);
- commits (id, display id, message, URL, created date, container id);
- branches (id, name, URL, last-updated date, container id);
- builds (id, display name, build number, state, URL, last-updated date);
- deployments (id, display name, state, URL, last-updated date, environment name and type);
- repositories (id, name, URL).

The manifest also declares `read:graph:design:external`, which Teamwork Graph may require for the artifacts field; RemedyTrail does not request or display design data.

### 3.3 Forge context

The Forge platform provides the app with the Jira site's cloud identifier and the opened work item's identifier so it can make the requests above.

## 4. How the data is used

Data is used only to build the panel view that the signed-in user sees in Jira. It is held in memory for the duration of the request and returned to the panel in that user's browser. RemedyTrail does not use data for profiling, advertising, analytics, training, or any purpose other than displaying the panel.

## 5. Storage, retention and deletion

- **RemedyTrail stores no data.** It has no database, no Forge storage (the `storage:app` scope is not requested), no file storage and no cache beyond the in-memory request.
- Because RemedyTrail keeps no data of its own, there is **no RemedyTrail-side retention period and nothing for RemedyTrail to delete**.
- Jira work items, Teamwork Graph data and links displayed in the panel remain in their source systems and are retained under the customer's Jira configuration and Atlassian's policies.
- **Diagnostic logs** (section 6) are written to Atlassian's Forge logging for the app. Their retention is governed by Atlassian's Forge platform logging policies; the app does not control or extend that period.

## 6. Logging and diagnostics

When a Jira REST or Teamwork Graph request fails, the backend writes a diagnostic log line to Atlassian's Forge logging (viewable to the app owner through Atlassian's developer console). Log lines are sanitised and are limited to at most five detailed error lines plus one summary line per panel load.

Each log line can contain:

- a random correlation identifier (prefixed `rt-`) generated for that request;
- the data source (Jira or Teamwork Graph), the error kind and the operation name;
- HTTP status code, and the Jira request ID or Teamwork Graph request/trace ID when one exists;
- GraphQL error message, code, classification, path and locations;
- for unexpected exceptions, the exception name and message.

Log lines **never contain** Jira or Teamwork Graph response data, request variables, request headers, access tokens, post-incident review field values, or attachment file names. Text written to logs is passed through a sanitiser that redacts bearer/basic tokens, JSON Web Tokens, Atlassian Resource Identifiers (ARIs), email addresses, UUIDs, long identifiers and long opaque tokens.

The panel itself receives only a safe error summary (state, source, error kind, whether retry is possible, and a request ID); it is never shown stack traces or raw error messages.

## 7. Permissions requested

RemedyTrail requests exactly these 11 read-only OAuth scopes and no others:

| Scope | Use |
|---|---|
| `read:jira-work` | Read the opened work item, related work items, issue links, subtasks, post-incident review fields, resolution, attachment metadata and total time spent |
| `read:graph:issue:jira` | Teamwork Graph: start the delivery-evidence query from a Jira work item |
| `read:graph:issue-status:jira` | Teamwork Graph: Jira status object type (declared; candidate for removal) |
| `read:graph:user:atlassian` | Teamwork Graph: Atlassian user object type (declared; candidate for removal) |
| `read:graph:pull-request:external` | Teamwork Graph: linked pull requests |
| `read:graph:commit:external` | Teamwork Graph: linked commits |
| `read:graph:branch:external` | Teamwork Graph: linked branches |
| `read:graph:build:external` | Teamwork Graph: linked builds |
| `read:graph:deployment:external` | Teamwork Graph: linked deployments |
| `read:graph:repository:external` | Teamwork Graph: linked repositories |
| `read:graph:design:external` | Teamwork Graph: design object type (declared; not displayed) |

RemedyTrail does **not** request any write or manage scope, `storage:app`, any admin module, any external egress permission, or any content-security-policy exception. See [PERMISSIONS.md](PERMISSIONS.md) for the detailed justification of each scope.

## 8. Data sharing

- RemedyTrail does **not** share, sell, rent or disclose data to the app owner or to any third party.
- There are no third-party integrations, analytics providers, advertising networks, or AI/LLM services in the app.
- The panel displays links to Jira work items and to external artifacts (for example pull requests, commits, builds and deployments) returned by Jira and Teamwork Graph. Selecting a link opens the source system under that system's own terms and privacy policy.
- Data is processed by Atlassian's Forge platform as part of hosting the app.

## 9. Security and access control

- All requests run **as the signed-in user**, so Jira project permissions and issue security levels are enforced by Jira and Teamwork Graph for every item shown.
- If a user does not have access to the app's Teamwork Graph scopes, Forge shows its standard consent prompt; RemedyTrail never bypasses it.
- RemedyTrail is read-only and cannot modify or delete Jira data.
- Jira requests are limited to the two read endpoints and the field list described in section 3, with paths built using Forge's `route` tag; Jira searches are bounded (at most 100 related work items); development evidence is checked for at most 30 work items per load, with at most 4 pages of 25 artifacts each.

## 10. Your choices and rights

- **Access:** everything the panel shows is data the signed-in user can already access in Jira and Teamwork Graph.
- **Uninstall:** a Jira site administrator can remove RemedyTrail from the site at any time. Because RemedyTrail stores no data, uninstalling leaves no RemedyTrail-held data behind.
- **Permissions:** a site administrator can review the app's permissions before installing it and can decline or revoke them.
- **Requests about Jira data:** requests to access, correct or delete Jira content are handled by the customer's Jira site administrators and Atlassian, not by RemedyTrail.
- **Diagnostic logs:** the app owner can be asked to remove app log entries through Atlassian's developer console where Atlassian's platform allows it.

## 11. Contact

**Support email:** samilondon323@gmail.com

For questions about this policy or the app, contact the support email above. Do not include confidential Jira data in a support request.

## 12. Changes to this policy

This policy describes the current implementation of RemedyTrail. If the app's data handling changes (for example, if storage, egress or new scopes are ever added), this policy will be updated before or when that change is released, and the **Last updated** date will be revised. The policy is versioned with the app's source repository.
