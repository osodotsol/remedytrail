# Corrective-action classification configuration

RemedyTrail decides whether a related work item is a **corrective-action candidate** by matching
its Jira work-type name against an active list of work types. This page records how that list is
validated, how it behaves when configuration is absent or unusable, and why M1.3 stops short of
persisting an administrator-editable configuration.

## Active list, sources and fallback

| State | When | Active list | Panel wording |
|---|---|---|---|
| `DEFAULT` | No configuration is supplied (the situation in production 2.1.0) | Documented defaults: `Priority action`, `Improvement action`, `Corrective action` | "RemedyTrail defaults" |
| `CONFIGURED` | A valid configured set is supplied | The configured set | "Configured list" |
| `FALLBACK` | A configured set was supplied but was invalid, or a configuration provider failed | Documented defaults | "RemedyTrail defaults (fallback)" plus the reason |

The validated model lives in `src/backend/classifier-config.js`:

- `resolveClassifierConfig(raw, { error })` never throws. Missing configuration -> `DEFAULT`.
  Non-object, missing/non-array `actionIssueTypes`, or an empty result -> `FALLBACK`
  (`INVALID_CONFIG`). A provider error -> `FALLBACK` (`CONFIGURATION_UNAVAILABLE`).
- Entries must be non-empty strings of at most 120 characters. Entries are trimmed, internal
  whitespace is collapsed, and duplicates (after canonicalisation) are collapsed, keeping the
  first spelling for display. Invalid entries are ignored and counted in a safe warning (raw
  entry text is never echoed). At most 50 work types are accepted; the excess is reported.
- Matching (`isCorrectiveAction`) uses `canonicalWorkType` on both sides: trim, strip a leading
  Jira `[System]` display marker, collapse whitespace, lowercase. No Jira issue type id is ever
  hard-coded; work types are matched by name.
- Subtasks are never classified automatically. A subtask counts only when its work type is in the
  active list (for example the default `Corrective action`, or a deliberately configured
  `Subtask`).

`src/backend/get-trail.js` accepts an optional `classifierConfigProvider` dependency — the single
seam a saved configuration source would plug into. **No provider is wired in `src/index.js`**, so
the deployed app uses the documented defaults. The panel never describes defaults or a fallback as
saved administrator settings.

## Why persistent administrator configuration is not included

Evaluated against current official Atlassian Forge documentation (checked 2026-12-20):

| Option | Admin-editable? | Permission / capability cost | Verdict |
|---|---|---|---|
| **Forge Key-Value Store (`@forge/kvs`)** | Yes, with a new `jira:adminPage` module for the UI | Requires adding the **`storage:app` scope** (new permission -> major version, admin consent, install upgrade). Billable above the free tier: KVS reads free up to 0.1 GB/month, writes free up to 0.1 GB/month; overage $0.055/GB reads and $1.090/GB writes. | **Blocked in M1.3.** New scope and storage capability require a separate technical and cost review. |
| **Jira entity properties** (project property) | Yes, with an admin page | Product storage is free, but writing requires **`write:jira-work`** (or beta granular `write:issue.property:jira`). RemedyTrail is read-only; a write scope violates the M1 constraints. | Rejected. |
| **Forge environment variables (`forge variables`)** | No — set by the app developer via CLI per environment, and only take effect after a redeploy | No new scope | Not administrator configuration; not selected. |
| **Static manifest / code constants** | No — developer only | None | Not administrator configuration; not selected. |
| **Session-only or panel-local state** | No | None | Rejected: would be fake persistence misrepresented as saved configuration. |

Sources: Forge storage overview and KVS API reference (`storage:app` scope requirement), Forge
platform pricing (free allowances and overage rates), Forge permissions reference, Jira admin
page module reference, Jira Cloud REST OpenAPI spec for `PUT /rest/api/3/issue/{issueIdOrKey}/properties/{propertyKey}` (`write:jira-work`).

## What a future, separately-approved configuration milestone would need

1. Add the `storage:app` scope to `manifest.yml` (major version; admin consent and installation
   upgrade) and a technical and cost review for KVS usage. Volume for a small list is tiny
   (one read per panel load), but the scope and pricing must still be approved.
2. Add a `jira:adminPage` (for example with `useAsConfig: true`) UI Kit page for Jira
   administrators to view, edit and reset the work-type list, with server-side validation using
   `resolveClassifierConfig`.
3. Implement a provider that reads/writes one installation-scoped KVS key and pass it as
   `classifierConfigProvider` to `createGetTrail` in `src/index.js`. Provider failures already
   fall back safely to the documented defaults (`CONFIGURATION_UNAVAILABLE`).
4. Decide site scope (per installation) versus project scope. Forge KVS is scoped per
   installation; project scope would need a different storage design.
