# RemedyTrail judge guide

This guide covers installing RemedyTrail on your own Jira Cloud site, building a small test set,
and checking what the panel shows. RemedyTrail is read-only: it never creates, edits, comments on
or transitions anything in Jira.

Production version: **2.1.0**. The app is distributed by installation link only; it is not on the
Atlassian Marketplace.

> **Timing.** Installing takes a few minutes. Creating the test set below means creating about
> eight work items and possibly adding work types and a link type. It has not yet been timed on a
> fresh judge site, so no duration is promised here.

## 1. What you need

| Requirement | Why |
|---|---|
| Jira Cloud site with the **new issue view** | RemedyTrail is a `jira:issuePanel`; the old issue view is not supported |
| **Site administrator** (and an **organization administrator** if that is someone else) | Forge apps are installed by a site admin. The read-only Teamwork Graph scopes need org-admin consent |
| The **installation link** | In the Devpost submission's testing instructions |
| **Browse projects** and **Edit issues** on the test project | Jira shows an issue-panel button only to users who can edit the issue |
| Jira admin rights to add work types and a link type | Only if your site does not already have them (§3.1) |

## 2. Install and open

1. Open the installation link, sign in as a site admin, and choose your site (product: Jira).
2. Review the permissions: `read:jira-work` and ten read-only `read:graph:*` scopes. There is no
   write, admin, storage or egress scope. Approve. If prompted, an org admin grants the
   Teamwork Graph scopes.
3. Check that **Jira settings → Apps → Manage apps** lists RemedyTrail.
4. Open any work item. In the toolbar under the issue title, select **RemedyTrail**. (If the
   button is not shown, look under the issue's **Apps** / `•••` menu.) The panel opens above
   **Activity**.
5. On a work item with no links you should see **"No related work items"**. That is a valid
   result, not an error.

**Refresh.** The panel loads once when opened. After you change links, work types or fields, use
**Refresh** in the panel's top-right corner. The header shows the time of the last load.

## 3. Primary test journey

You need your own data, because the screenshots in the README come from the developer's site
(SECOPS-151 and SECOPS-157), which you do not have. Use any project; a new team-managed project
is fine.

### 3.1 Work types and link type

Matching is by **name**: it ignores case and extra spaces, and a leading `[System]` marker is
stripped.

| Work type | Role |
|---|---|
| `Incident` or `Security Incident` | The incident |
| `Post-incident review` | The review. Jira may display it as `[System] Post-incident review` |
| `Priority action`, `Improvement action`, `Corrective action` | Corrective-action candidates (the built-in defaults) |
| `Bug` (or `Task`) | Related work that must **not** be counted |
| Any subtask type | To show that subtasks are not counted automatically |

For the review step you also need an issue-link type with the inward description **`is caused
by`** (Jira's `Problem/Incident` link type usually has it). **Relates** also works.

*If you cannot add the three action work types,* the journey still works: every related item
appears under **Unclassified related work** with its *Why not counted* reason, and the candidate
counts are 0. That is how the screenshots in the README look.

### 3.2 Incident view

1. Create **DEMO-1**, type `Incident`.
2. Create **DEMO-2**, type `Priority action`. Leave it unassigned with no due date. Link it so
   that DEMO-1 *is blocked by* DEMO-2.
3. Create **DEMO-3**, type `Improvement action`. Assign it, give it a **past** due date, and link it
   to DEMO-1 with *relates to*.
4. Create **DEMO-4**, type `Corrective action`. Assign it, give it a future due date, move it to
   **Done**, and link it to DEMO-1 with *relates to*.
5. Create **DEMO-5**, type `Bug`, linked to DEMO-1 with *relates to*.
6. Create subtask **DEMO-6** under DEMO-1.

Open **DEMO-1 → RemedyTrail**. Expected:

- Flow line: `This incident DEMO-1 → 5 related work items · 3 corrective-action candidates · 2 open · 1 overdue`
- Remediation health: **1 overdue**.
- Candidates DEMO-2 (*Needs attention*), DEMO-3 (*Overdue*) and DEMO-4 (*Done, evidence
  unavailable*, unless a development tool links real artifacts to it).
- The real link direction is shown, for example `is blocked by`.
- **Unclassified related work**: DEMO-5 and DEMO-6, each with *Why not counted*.
- Every row has an **Evidence** summary, for example
  `Attachments: none attached · Time: none logged · Development: none returned`.

### 3.3 Review view (discovery and completeness)

1. Create **DEMO-10**, type `Post-incident review`.
2. Link it so that **DEMO-10 is caused by DEMO-1**.
3. Open **DEMO-10 → RemedyTrail**. Expected:
   - The flow line starts `This review DEMO-10 → candidate incident DEMO-1 → …`.
   - A notice **"Candidate incident, not confirmed as primary"** explains that DEMO-1 was found
     through a link, not through a Primary incident field.
   - DEMO-1's subtask and *relates to* items are discovered one hop further, with provenance such
     as `Via DEMO-1: subtask`. DEMO-2's *blocks* link is not followed by default rules.
   - **POST-INCIDENT REVIEW COMPLETENESS** lists Investigation reason, Root cause, Workaround and
     Primary incident. A field your site does not have shows **Not configured**, which is
     different from **Missing** (the field exists but is empty).
4. Optional: add custom fields named exactly `Investigation reason`, `Root cause` and `Workaround`
   to the review screen and fill them in. They change to **Complete**. A `Primary incident` field
   set to DEMO-1 replaces the candidate notice with **Primary incident**.

The expected text above was produced by running the app's real backend and presenter code on this
data set. It has not yet been confirmed on an independent judge site.

### 3.4 Optional: development evidence (Teamwork Graph)

If a development tool (for example Bitbucket or GitHub for Jira) is connected and indexed, mention
`DEMO-4` in a branch name, commit message or pull-request title, then refresh. Matching artifacts
appear under the action's evidence. Without a connected tool, Development shows **none returned**.
This has not been demonstrated with real artifacts yet; see [TEAMWORK_GRAPH.md](TEAMWORK_GRAPH.md).

## 4. Reading the evidence states

| Panel text | Meaning |
|---|---|
| `Attachments: 2` / `2 attached` | Jira returned two attachments. Shown as a *possible* deliverable, never a confirmed one |
| `none attached` / `None attached` | Jira returned the field and it was empty |
| `Could not check` | Jira did not return attachment information (disabled or not visible to you). **Not the same as none** |
| `Time: none logged` | Time tracking returned no logged time |
| `Unavailable` (time) | Time tracking is disabled or hidden. **Not the same as none** |
| `Development: none returned` | The Teamwork Graph query succeeded and returned no artifact you can read |
| `Could not load` (development) | The query failed. **Not the same as none**; a warning explains why |
| `Not checked` (development) | The per-load limit of 30 checked items was reached |
| `Not retrieved` | Full details for the item could not be loaded |
| `Verification: Not established` | Always. RemedyTrail never certifies a fix |

## 5. Checklist

- [ ] The panel opens; the empty state is clear and not an error.
- [ ] The flow line and remediation health summarise the trail.
- [ ] Real link types and directions are shown.
- [ ] Only configured work types are counted; a `Bug` and a subtask show *Why not counted*.
- [ ] On the review, the candidate incident is labelled a candidate and provenance is shown.
- [ ] Completeness separates Missing, Not configured and Complete.
- [ ] Every row has evidence; unknown states are never shown as none; verification is *Not established*.

## 6. Troubleshooting

| Symptom | Cause and action |
|---|---|
| No RemedyTrail button | You need **Edit issues** on the project and the new issue view. A Jira admin can use **Show for all work items** |
| "RemedyTrail needs an updated permission" | A site admin must approve the current version's scopes |
| "No linked incident explored" on the review | The incident must be type `Incident`/`Security Incident`, linked with *is caused by* (review side) or *relates to* |
| Completeness shows **Not configured** | No custom field with that exact name is visible on the site |
| "Partial results" | One read failed; links and subtasks still show. Use **Refresh** |
| Development **Could not load** | Teamwork Graph returned an error for that item. The panel shows a warning; other items still load. Use **Refresh** |

## 7. Limitations

- Read-only. No storage, no egress, no AI services. Everything is filtered by your own Jira
  permissions.
- No saved admin configuration: the corrective-action work types are the built-in defaults
  ([CONFIGURATION.md](CONFIGURATION.md)).
- Descriptions, comments, work logs, history and remote links are not read.
- Teamwork Graph (a Forge Preview feature) omits items you or the app cannot read, so missing
  development evidence may be incomplete.
- Uninstall: **Jira settings → Apps → Manage apps → RemedyTrail → Uninstall**. Nothing is left
  behind, because RemedyTrail stores no data.

Full access notice: [ACCESS_NOTICE.md](ACCESS_NOTICE.md).
