# RemedyTrail

**From incident lessons to verified fixes.**

A read-only Jira issue panel, built on Atlassian Forge, that follows an incident or post-incident
review through to its corrective work and shows the evidence for each item. RemedyTrail presents
the evidence that is available. It never certifies that a fix is verified: verification is always
shown as **Not established**, and that decision stays with your team.

[**▶ Demo video (YouTube)**](https://youtu.be/oORHGKSk4SI) · [Judge guide](docs/JUDGE_GUIDE.md) · [Installation link](#links) ·
[Architecture](docs/ARCHITECTURE.md) · [Teamwork Graph integration](docs/TEAMWORK_GRAPH.md)

![RemedyTrail panel on a post-incident review: candidate incident, review completeness and remediation health](docs/assets/screenshots/rt-review-panel-completeness.png)

<sub>A real post-incident review on the demo site, captured on the release candidate (development
environment, hence the DEV badge) on 22 Dec 2026. A vendor name is redacted.</sub>

## The problem

Closing an incident is not the same as fixing what caused it. After the review, the corrective
work is spread across issue links, subtasks, custom fields and development tools. Nobody can see
in one place whether the actions exist, who owns them, whether they are overdue, and what evidence
backs them. A ticket marked *Done* looks the same whether or not anything shipped.

## What RemedyTrail does

1. **Finds the trail.** From a post-incident review it locates the incident (the Primary incident
   field, or a linked incident clearly labelled *candidate*). It then collects that incident's
   related work one hop further and shows how each item was found ("Via SECOPS-151: subtask").
2. **Classifies corrective actions transparently.** Only configured work types count. Every other
   item stays visible with a *Why not counted* reason.
3. **Checks review completeness.** Investigation reason, Root cause, Workaround and Primary
   incident are each shown as Complete, Missing, Not configured or Unavailable, never confused.
4. **Shows evidence per item, without overclaiming.** For each item it shows workflow, resolution,
   attachments (metadata only), time logged and development artifacts from Teamwork Graph. Unknown
   is never shown as none, and verification stays *Not established*.

```mermaid
flowchart LR
  PIR[Post-incident review] -->|Primary incident field<br/>or candidate link| INC[Incident]
  INC -->|links, subtasks<br/>one bounded hop| WORK[Related work]
  WORK --> CLS{Corrective-action<br/>work type?}
  CLS -->|yes| ACT[Candidate + follow-through]
  CLS -->|no| UNC[Unclassified + why not counted]
  ACT --> EV[Evidence: workflow · attachments · time ·<br/>Teamwork Graph development · verification not established]
  UNC --> EV
```

## Judge quickstart

1. Install with the installation link from the Devpost submission (site admin, Jira Cloud,
   new issue view).
2. Open any work item, then select **RemedyTrail** in the issue's apps toolbar. The panel opens
   above **Activity**. Use **Refresh** in the panel to reload.
3. For a meaningful result, create the small test set in
   [JUDGE_GUIDE.md §3](docs/JUDGE_GUIDE.md#3-primary-test-journey): one incident, three action
   items, a bug, a subtask and a review. The guide gives the exact expected panel text for each
   step.

## Architecture

One `jira:issuePanel` (UI Kit, `@forge/react`) calls one resolver function (`nodejs24.x`). The
resolver reads Jira REST and Teamwork Graph **as the viewing user** and returns a view model. It
has no storage, no egress and no write calls.

| Concern | Code | Tests |
|---|---|---|
| Resolver entry, user-context transports | [src/index.js](src/index.js), [get-trail.js](src/backend/get-trail.js) | resolver-init, diagnostics |
| Jira REST client (issue, field list, JQL search) | [jira.js](src/backend/jira.js) | jira |
| Relationships, provenance, cycle and self-link guards | [relations.js](src/backend/relations.js), [discovery.js](src/backend/discovery.js) | relations, discovery, live-shape-discovery |
| Review completeness | [completeness.js](src/backend/completeness.js) | completeness |
| Classification and follow-through | [classify.js](src/backend/classify.js), [classifier-config.js](src/backend/classifier-config.js) | classify-and-queries, classifier-config |
| Evidence contract | [evidence.js](src/backend/evidence.js) | evidence-coverage |
| Teamwork Graph query and client | [queries.js](src/backend/queries.js), [graph.js](src/backend/graph.js) | graphql-query, graph |
| Orchestration and bounds | [trail.js](src/backend/trail.js) | trail |
| Presentation | [present.js](src/frontend/present.js), [index.jsx](src/frontend/index.jsx) | present, ux-refinements |

Diagrams, bounds and failure handling: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Teamwork Graph integration

The resolver calls `jiraWorkItemDevelopmentArtifacts` through `api.asUser().requestTeamworkGraph`
([src/index.js:22](src/index.js#L22)). It reads pull requests, commits, branches, builds and
deployments for up to 30 related work items per load, with ten read-only `read:graph:*` scopes.

| Status | Result |
|---|---|
| Implemented, all five artifact types | Yes: [queries.js:38-53](src/backend/queries.js#L38-L53) |
| Schema-validated and unit-tested | Yes: 14 tests in [graphql-query.test.js](test/graphql-query.test.js) |
| Live query succeeds with no artifacts (development and production 2.1.0) | Yes: SECOPS-157 and SECOPS-151 show "Development: none returned" |
| Live retrieval of a real PR, commit, branch, build or deployment | **Not yet demonstrated**: the demo site has no connected development tool |

A real defect was found and fixed: GraphQL `FieldsConflict` on `state`, repaired with response
aliases. See [docs/TEAMWORK_GRAPH.md](docs/TEAMWORK_GRAPH.md).

## Tests and verification

| Check | Result | When |
|---|---|---|
| `npm test` (Node test runner, synthetic fixtures) | 181 passed, 0 failed | Re-run 22 Dec 2026 |
| `npm run typecheck` (`tsc`, `checkJs`) | Clean | Re-run 22 Dec 2026 |
| `npm run validate:manifest` (`@forge/manifest`) | `MANIFEST_VALID` | Re-run 22 Dec 2026 |
| `npm run check` (all three) | Exit 0 | Re-run 22 Dec 2026 |
| Frontend bundle (Forge Native UI webpack config, offline) | `UI_BUNDLE_OK`, 0 warnings | Re-run 22 Dec 2026 |
| `npx forge lint` | No issues found | Owner-run, authenticated CLI, 22 Dec 2026 |
| Production browser check, SECOPS-157 and SECOPS-151 | Passed | Owner-observed on 2.1.0, 22 Dec 2026 |

181 is the number of test cases, not the number of features. No coverage percentage is measured.
Details: [docs/TESTING.md](docs/TESTING.md).

## Permissions and privacy

The app requests 11 read-only scopes: `read:jira-work` plus ten `read:graph:*`. It has no write,
admin or `storage:app` scope, no external egress and no AI services, and it stores no data. Every
request runs as the viewing user, so Jira permissions and issue security apply. Attachment
contents are never downloaded. Only the id, a shortened file name and the date are kept.
See [PERMISSIONS.md](docs/PERMISSIONS.md) and the
[privacy policy](https://gist.github.com/osodotsol/e1c2f07913f95d9cf150c5a8166e0bb1)
(mirrored in [docs/PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md)).

## Release status

| Environment | Version | Evidence |
|---|---|---|
| Production | **2.1.0** (22 Dec 2026) | Deployed; existing installation upgraded; SECOPS-157 and SECOPS-151 checked in the browser by the owner. Production logs not yet independently reviewed |
| Development | Release candidate | Same scenarios checked in the browser by the owner before promotion. The exact development version number is not recorded here |

Both installations are on the same Jira site. No independent-tenant test has been run.

## Known limitations

- **No live positive Teamwork Graph result yet.** Artifact rendering is covered by fixtures only.
  "None returned" means Teamwork Graph returned nothing the viewer can read. It does not mean no
  work exists.
- **No saved admin configuration.** The corrective-action work types are the documented defaults
  (`Priority action`, `Improvement action`, `Corrective action`). See
  [CONFIGURATION.md](docs/CONFIGURATION.md).
- **No Primary incident field on the demo site,** so the demo shows the *candidate incident* path.
- **Not read:** descriptions, comments, work-log entries, history or remote links.
- **Bounded:** at most 100 related items, 3 linked incidents explored, and 30 items checked for
  development evidence per load.
- Teamwork Graph is a Forge Preview feature.

## Documentation

| Document | For |
|---|---|
| [JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md) | Install, test journey, expected results, troubleshooting |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, bounds, failure handling |
| [TEAMWORK_GRAPH.md](docs/TEAMWORK_GRAPH.md) | Teamwork Graph capability matrix, the FieldsConflict repair |
| [EVIDENCE_MODEL.md](docs/EVIDENCE_MODEL.md) | Evidence categories and states |
| [TESTING.md](docs/TESTING.md) | Commands, results, local versus live |
| [PERMISSIONS.md](docs/PERMISSIONS.md) · [ACCESS_NOTICE.md](docs/ACCESS_NOTICE.md) | Scopes and access limits |
| [CONFIGURATION.md](docs/CONFIGURATION.md) | Corrective-action work types |
| [PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md) | Privacy policy (mirror of the public Gist) |

## Links

- **Demo video:** [RemedyTrail on YouTube](https://youtu.be/oORHGKSk4SI) (3 min 59 s)
- **Installation link:** included in the Devpost submission's testing instructions (not published
  in this repository).

## Local development

```sh
npm install
npm run check        # manifest validation + typecheck + tests
npx forge deploy -e development   # requires an authenticated Forge CLI
```

Built for Atlassian Codegeist 2026 (Apps for Software Teams; Teamwork Graph bonus).
License: not yet chosen (`package.json` is `UNLICENSED`). All rights reserved.
