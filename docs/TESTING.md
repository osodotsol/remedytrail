# Testing and verification

## Commands

```sh
npm test                    # node --test "test/*.test.js"  (synthetic fixtures, no network)
npm run typecheck           # tsc -p .  (checkJs over src/ and test/)
npm run validate:manifest   # official @forge/manifest rules, offline
npm run check               # all three
npx forge lint              # needs an authenticated Forge CLI
```

## Results

| Check | Result | Date | How obtained |
|---|---|---|---|
| `npm test` | 181 passed, 0 failed, 0 skipped | 22 Dec 2026 | Re-run during documentation preparation |
| `npm run typecheck` | Clean | 22 Dec 2026 | Re-run |
| `npm run validate:manifest` | `MANIFEST_VALID` | 22 Dec 2026 | Re-run |
| `npm run check` | Exit 0 | 22 Dec 2026 | Re-run |
| Frontend bundle (Forge `getNativeUiBuildConfig`, webpack, offline) | `UI_BUNDLE_OK` (main.js, 126.js), 0 warnings, 0 errors | 22 Dec 2026 | Re-run |
| Backend module start-up | Handler is a function; no-context call returns `NO_CONTEXT` | 22 Dec 2026 | Re-run (module import, not the full Forge bundle) |
| `npx forge lint` | No issues found | 22 Dec 2026 | Owner-run in an authenticated terminal |
| Development browser check (SECOPS-157, SECOPS-151) | Passed | 22 Dec 2026 | Owner-observed |
| Production 2.1.0 browser check (SECOPS-157, SECOPS-151) | Passed | 22 Dec 2026 | Owner-observed |
| Production logs after 2.1.0 | **Not reviewed** | — | — |

181 counts test cases, not features, and no coverage percentage is measured.

## What the tests cover

| File | Tests | Covers |
|---|---|---|
| discovery.test.js | 21 | Review → incident discovery, candidate vs primary, one-hop limit, link rules, caps |
| diagnostics.test.js | 19 | Sanitised logs, error caps, correlation IDs, no attachment names in logs |
| evidence-coverage.test.js | 18 | Evidence states, attachment trimming, time-spent edge cases, unknown ≠ none |
| classifier-config.test.js | 17 | Work-type list validation, defaults, fallback, canonical matching |
| completeness.test.js | 17 | Missing vs Not configured vs Unavailable vs Complete |
| graphql-query.test.js | 14 | FieldsConflict regression, aliases, validation gate, `ABSENT` vs `UNAVAILABLE` |
| classify-and-queries.test.js | 12 | Classification, follow-through, evidence grouping, ARI building |
| live-shape-discovery.test.js | 12 | Discovery on payload shapes recorded from the live site |
| trail.test.js | 12 | End-to-end view model, partial results, isolation of failures, the 30-item cap |
| graph.test.js | 8 | GraphQL client, paging, error classification, consent pass-through |
| jira.test.js | 8 | Jira client, request shapes, error kinds |
| present.test.js | 8 | Flow line, remediation health, no "fixed" or "remediated" wording |
| ux-refinements.test.js | 7 | Presentation refinements |
| relations.test.js | 5 | Links, subtasks, provenance, self-links |
| resolver-init.test.js | 3 | Resolver wiring under the Forge bundler's ESM behaviour |

## Local versus live

| Claim | Local tests | Live |
|---|---|---|
| Discovery, completeness, classification | Yes | Yes (SECOPS-157, SECOPS-151; dev and production) |
| Evidence column: attachments, time, development "none returned" | Yes | Yes (dev and production 2.1.0) |
| FieldsConflict repaired | Yes (real GraphQL validator, documented schema) | Yes (no load failure in dev and production) |
| Positive PR, commit, branch, build or deployment display | Yes (synthetic fixtures) | **No** |
| Independent tenant | — | **No** (dev and production share one site) |
| Persistent admin configuration | Model tested | Not implemented |
