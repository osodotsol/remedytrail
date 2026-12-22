# RemedyTrail

**From incident lessons to verified fixes.**

[![Forge app](https://img.shields.io/badge/Atlassian%20Forge-production%202.1.0-0052CC)](#what-the-evidence-shows)
[![tests](https://img.shields.io/badge/tests-181%20passing-1f7a4d)](docs/TESTING.md)
[![scopes](https://img.shields.io/badge/scopes-11%2C%20all%20read--only-1f7a4d)](docs/PERMISSIONS.md)
[![Teamwork Graph](https://img.shields.io/badge/Teamwork%20Graph-5%20artifact%20types-6554C0)](docs/TEAMWORK_GRAPH.md)

An incident can be marked **Done** while the work that should prevent it happening again is
scattered across links, subtasks, review fields and development tools, with nothing showing
whether any of it happened. **RemedyTrail puts that trail back together inside Jira.** It goes
from the incident to its post-incident review, its related work and the engineering evidence
behind each item, and it says plainly what it could and could not find.

**[▶ Watch the demo](https://youtu.be/oORHGKSk4SI)** ·
**[Judge guide](docs/JUDGE_GUIDE.md)** ·
[Install](#check-remedytrail-yourself) ·
[Architecture](docs/ARCHITECTURE.md) ·
[Evidence model](docs/EVIDENCE_MODEL.md) ·
[Teamwork Graph](docs/TEAMWORK_GRAPH.md)

![RemedyTrail on a post-incident review: the review is traced to its incident, completeness is checked field by field, and remediation health is summarised](docs/assets/screenshots/rt-review-panel-completeness.png)

<sub>A real post-incident review, SECOPS-157, on our demo site. RemedyTrail found the incident it
came from, flagged three undocumented review fields and counted six related work items. Captured
on the release candidate that became production 2.1.0, before promotion (hence the DEV label). A
vendor name is redacted.</sub>

RemedyTrail shows the evidence that exists. It never decides that a fix is verified: that stays
a human judgement, and the panel always says **Verification: Not established**.

---

## What RemedyTrail changes

Jira already holds most of this information. RemedyTrail changes how it is assembled and how
honestly it is described.

| Instead of… | RemedyTrail… | Where |
|---|---|---|
| A list of linked tickets | Records **how each item was found**: `is caused by`, `Via SECOPS-151: subtask`. A link-derived incident is labelled a *candidate*, never the authoritative one | [discovery.js](src/backend/discovery.js), [relations.js](src/backend/relations.js) |
| Treating every related ticket as follow-up work | Counts only configured **corrective-action work types** and gives every other item a *Why not counted* reason | [classify.js:43](src/backend/classify.js#L43) |
| Reading **Done** as finished | Shows the evidence behind each item side by side: resolution, attachments, logged time, Teamwork Graph development artifacts | [evidence.js](src/backend/evidence.js) |
| Showing an empty list when a lookup fails | Separates **none returned** from **could not load**, **not retrieved** and **not checked**. An unknown is never shown as an absence | [EVIDENCE_MODEL.md](docs/EVIDENCE_MODEL.md) |
| Calling linked evidence "verified" | Keeps **Verification: Not established** for every item, whatever evidence is linked | [evidence-coverage.test.js:471](test/evidence-coverage.test.js#L471) |

```mermaid
flowchart LR
  PIR["Post-incident review"] -->|"Primary incident field,<br/>or link → candidate"| INC["Incident"]
  INC -->|"links + subtasks<br/>one bounded hop"| REL["Related work<br/>with provenance"]
  REL --> Q{"Corrective-action<br/>work type?"}
  Q -->|yes| ACT["Candidate<br/>owner · due · follow-through"]
  Q -->|no| UNC["Unclassified<br/>why not counted"]
  ACT --> EV["Evidence per item<br/>workflow · attachments · time ·<br/>Teamwork Graph artifacts"]
  UNC --> EV
  EV --> V["Verification:<br/>Not established"]
```

## What the evidence shows

### A. The product in production

Production **2.1.0** was deployed on 22 Dec 2026, and the existing installation was upgraded
without new scopes. The two scenarios below were then checked in the production panel by the
owner. Both use records on our own demo site.

| Scenario | What RemedyTrail returned | Verified in |
|---|---|---|
| **SECOPS-157**, a post-incident review with no Primary incident field on the site | Found SECOPS-151 through its `is caused by` link and labelled it a *candidate incident*. **6 related work items**: 1 direct and 5 discovered through SECOPS-151, each with its path. Review completeness: Investigation reason, Root cause and Workaround **Missing**; Primary incident **Not configured** | Production 2.1.0 (owner browser check); release candidate |
| **SECOPS-151**, the incident itself | **7 related work items**, 0 corrective-action candidates under the default work types, each with a *Why not counted* reason and an evidence summary | Production 2.1.0 (owner browser check); release candidate |
| Evidence states on those rows | e.g. `Attachments: 2 · Time: none logged · Development: none returned`, and `Attachments: none attached` on the subtasks. Verification **Not established** | Production 2.1.0 (owner browser check); values as captured on the release candidate |

![Related work with discovery provenance, classification reasons and per-row evidence](docs/assets/screenshots/rt-related-work-provenance-evidence.png)

### B. The engineering

| Check | Result | Proof |
|---|---|---|
| Unit and integration tests (`node:test`, synthetic fixtures) | **181 passed, 0 failed** (test cases, not a coverage measure) | [TESTING.md](docs/TESTING.md) |
| Type checking (`tsc`, `checkJs`) | Clean | `npm run typecheck` |
| Manifest (`@forge/manifest` official rules) | `MANIFEST_VALID` | [validate-manifest.cjs](scripts/validate-manifest.cjs) |
| `forge lint` | No issues found (owner-run, authenticated CLI) | [TESTING.md](docs/TESTING.md) |
| Frontend bundle (Forge Native UI build) | `UI_BUNDLE_OK`, 0 warnings | [TESTING.md](docs/TESTING.md) |
| Teamwork Graph query regression (real GraphQL validator) | Old query fails exactly as in the field; new query validates with zero errors | [graphql-query.test.js](test/graphql-query.test.js) |
| Bounded traversal | Caps on incidents, records and depth; cycles and self-links excluded | [discovery.test.js:105-129](test/discovery.test.js#L105-L129) |
| Honest failure states | A failed search stays *partial*, never empty; one failed lookup is isolated | [trail.test.js:104-160](test/trail.test.js#L104-L160) |

All local results were re-run on 22 Dec 2026.

### C. The platform

One Forge issue panel and one Node.js 24 resolver. It reads **Jira REST** and **Teamwork Graph**
as the viewing user, requests **11 read-only scopes**, stores nothing, and makes no external calls
and no Jira writes. Full mapping in the next section.

## Every Atlassian capability RemedyTrail uses

| Capability | What it does in RemedyTrail | Why it is needed | Source | Test | Production |
|---|---|---|---|---|---|
| **Forge `jira:issuePanel`** (UI Kit) | Native panel on the issue view, opened from the issue toolbar | Follow-through belongs where the team already reads the incident | [manifest.yml](manifest.yml), [index.jsx](src/frontend/index.jsx) | `MANIFEST_VALID` | 2.1.0 ✔ |
| **Forge function** (`nodejs24.x`) | One resolver, `getTrail`, with correlation IDs and safe error shapes | Keeps tokens and raw responses off the client | [index.js](src/index.js), [get-trail.js:36](src/backend/get-trail.js#L36) | resolver-init, diagnostics | 2.1.0 ✔ |
| **`api.asUser()`** | Every Jira and Teamwork Graph request runs as the viewer | Jira permissions and issue security apply to every row | [index.js:22,43-50](src/index.js#L22) | jira, graph | 2.1.0 ✔ |
| **Jira REST v3** | Issue, field list and one bounded JQL search. Links with type and direction, subtasks, review fields, resolution, attachment metadata, time spent | Relationships, completeness and workflow evidence | [jira.js](src/backend/jira.js) | jira, discovery, completeness | 2.1.0 ✔ |
| **Teamwork Graph GraphQL**, `jiraWorkItemDevelopmentArtifacts` | Development artifacts per work item, as the viewer, for up to 30 items per load | Engineering evidence that lives outside Jira | [queries.js:38-53](src/backend/queries.js#L38-L53), [graph.js](src/backend/graph.js) | graphql-query, graph | Query succeeds; **no artifacts on demo site** |
| **Five artifact types** | Pull requests, commits, branches, builds, deployments, grouped and summarised | Each is a different kind of delivery signal | [classify.js:98-119](src/backend/classify.js#L98-L119) | classify-and-queries, graphql-query | Rendering fixture-tested only |
| **Evidence aggregation** | Per-row states for workflow, attachments, time, possible deliverable, development and verification | Unknown must never read as absent | [evidence.js:119](src/backend/evidence.js#L119), [trail.js:133-171](src/backend/trail.js#L133-L171) | evidence-coverage, trail | 2.1.0 ✔ |
| **Presentation** | Flow line, remediation health, completeness rows, evidence text | Readable at a glance, careful in wording | [present.js:314-387](src/frontend/present.js#L314-L387) | present, ux-refinements | 2.1.0 ✔ |

<details>
<summary><b>A real Teamwork Graph defect, found live and fixed in 2.1.0</b></summary>

<br>

The development build reported every development lookup as *could not load*. Teamwork Graph
returned HTTP 200 with a GraphQL `ValidationError` (*FieldsConflict*). The query selected `state`
on both `ExternalBuild`, where it is a `String`, and `ExternalDeployment`, where it is the
`ExternalDeploymentState` enum. GraphQL rejects one response name with two types in sibling
fragments, so the whole document failed.

- **Repair:** response aliases `buildState: state` and `deploymentState: state`
  ([queries.js:36,46-47](src/backend/queries.js#L36)), mapped back to the internal `state` by
  `withAliasedState` ([classify.js:87](src/backend/classify.js#L87)). Every artifact field is kept.
- **Safety net:** if a document is ever rejected again, it is not re-sent for the rest of the load,
  and affected items show *unavailable, not absent* ([graph.js:154](src/backend/graph.js#L154)).
- **Regression tests:** 14 tests using the real `graphql` validator. The old query reproduces the
  error at the exact logged positions (9:59 and 10:52), and the new one validates cleanly.
- **Live:** after the fix, development and then production 2.1.0 show
  `Development: none returned` instead of *could not load*.

A successful empty answer is **not** positive retrieval. No real pull request, commit, branch,
build or deployment has yet been retrieved live, because the demo site has no connected
development tool. Details: [TEAMWORK_GRAPH.md](docs/TEAMWORK_GRAPH.md).

</details>

## Check RemedyTrail yourself

Our SECOPS records exist only on our demo site. The [judge guide](docs/JUDGE_GUIDE.md) gives you a
small data set to create on yours, with the exact panel text to expect at each step.

1. **Install.** Use the installation link in the Devpost submission's testing instructions. You
   need a site admin on a Jira Cloud site with the new issue view; an org admin grants the
   read-only Teamwork Graph scopes if prompted.
2. **Open.** Open any work item and select **RemedyTrail** in the issue toolbar. The panel opens
   above *Activity*. **Refresh** reloads it.
3. **Create the data set** ([guide §3](docs/JUDGE_GUIDE.md#3-primary-test-journey)):
   - one `Incident` with three action items (`Priority action`, `Improvement action`,
     `Corrective action`), a `Bug` and a subtask;
   - one `Post-incident review` linked as *is caused by* the incident.
4. **Expect** on the incident:
   `This incident DEMO-1 → 5 related work items · 3 corrective-action candidates · 2 open · 1 overdue`.
   On the review: a *candidate incident* notice, discovered items with `Via DEMO-1: …` provenance,
   and the completeness checklist.
5. **Read the evidence states** with [guide §4](docs/JUDGE_GUIDE.md#4-reading-the-evidence-states):
   *none returned* means the lookup succeeded and found nothing. *Could not load* means the
   lookup failed.

| Depends on | Effect if missing |
|---|---|
| The three action work types | Everything is listed as *unclassified* with reasons; candidate counts are 0 |
| A `Primary incident` field | The review uses the *candidate incident* path (as on our demo site) |
| Review fields `Investigation reason`, `Root cause`, `Workaround` | Shown as **Not configured**, which is different from **Missing** |
| A connected development tool (Bitbucket, GitHub…) | Development shows *none returned* |

Troubleshooting is in [guide §6](docs/JUDGE_GUIDE.md#6-troubleshooting). Creating the data set has
not yet been timed on a fresh judge site.

## For the judges

| Judging criterion | What to inspect | Evidence |
|---|---|---|
| **Technological implementation** | Resolver, bounded discovery, Jira REST and Teamwork Graph queries, failure handling | [Capability map](#every-atlassian-capability-remedytrail-uses), [ARCHITECTURE.md](docs/ARCHITECTURE.md), [TESTING.md](docs/TESTING.md) |
| **Design** | A native issue panel; distinct states for missing, not configured, unavailable and none | [Screenshots](#what-the-evidence-shows), [EVIDENCE_MODEL.md](docs/EVIDENCE_MODEL.md), [demo](https://youtu.be/oORHGKSk4SI) |
| **Potential impact** | Following an incident through to its corrective work without leaving Jira | [The problem](#remedytrail), [demo](https://youtu.be/oORHGKSk4SI) |
| **Innovation / idea** | Provenance, transparent classification, evidence that never turns into a verdict | [What RemedyTrail changes](#what-remedytrail-changes) |
| **Presentation** | An end-to-end working demo and a reproducible judge journey | [Demo video](https://youtu.be/oORHGKSk4SI), [JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md) |

Bonus entered: **Best apps with Teamwork Graph integration** (consumes the Teamwork Graph API).

## Permissions and privacy

The app requests `read:jira-work` plus ten `read:graph:*` scopes. There is no write, admin or
`storage:app` scope, no egress and no AI service, and **nothing is stored**. Attachment contents
are never downloaded: only the id, a shortened file name and the date are kept, and URLs, authors,
types and sizes are discarded. Logs are sanitised and never contain response data or file names.
→ [PERMISSIONS.md](docs/PERMISSIONS.md) ·
[privacy policy](https://gist.github.com/osodotsol/e1c2f07913f95d9cf150c5a8166e0bb1)
(mirror: [PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md))

## Known limitations

- **No live positive Teamwork Graph result yet.** Artifact display is covered by synthetic
  fixtures. *None returned* can also mean Teamwork Graph hid items the viewer cannot read.
- **No saved admin configuration.** The corrective-action work types are fixed defaults
  ([CONFIGURATION.md](docs/CONFIGURATION.md)).
- **No independent-tenant test yet.** Development and production installs share one Jira site.
  Production logs after 2.1.0 have not been reviewed.
- **Not read:** descriptions, comments, work logs, history and remote links.
- **Bounded by design:** 100 related items, 3 linked incidents, one extra hop, 30 development
  lookups per load.
- Teamwork Graph is a Forge Preview feature.

## Documentation

[Judge guide](docs/JUDGE_GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) ·
[Teamwork Graph](docs/TEAMWORK_GRAPH.md) · [Evidence model](docs/EVIDENCE_MODEL.md) ·
[Testing](docs/TESTING.md) · [Permissions](docs/PERMISSIONS.md) ·
[Access notice](docs/ACCESS_NOTICE.md) · [Configuration](docs/CONFIGURATION.md) ·
[Privacy policy](docs/PRIVACY_POLICY.md)

```sh
npm install && npm run check      # manifest validation + typecheck + 181 tests
```

Built for Atlassian Codegeist 2026 (Apps for Software Teams).
Released under the [MIT License](LICENSE). Copyright (c) 2026 Oti Samuel Osondu.

<sub>Atlassian, Jira and Forge are trademarks of Atlassian. Screenshots show RemedyTrail running inside
Jira Cloud; the Jira interface itself is not covered by this licence.</sub>
