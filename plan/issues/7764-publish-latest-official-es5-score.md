---
id: 7764
title: "Show the latest landed ES5 standalone IR measurement in the path comparison"
status: done
sprint: current
created: 2026-12-03
completed: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: website
goal: ir-full-coverage
depends_on: []
---

The existing merge gate measures ES5 and publishes a complete file ledger. The December 3 measurement on main at 21f42b0992 records 4,657 host-free passes in 9,029 files. The path-comparison row was reading only the last full-corpus run.

Read the newer official edition row from its validated IR envelope for an exact ES5 selection. Show the corresponding commit and date. Keep cumulative multi-edition figures and strict estimates tied to one full run. Retry the observed HTTP/2 stream cancellation that interrupted Pages run 47154755396 while fetching historical measurement metadata.

## Tests

Both tests are changed in this PR and run in CI.

- `scripts/website-ir-view-state.test.mjs`, case "uses the landed ES5 measurement and its own provenance only for its matching scope": the path-comparison row takes the pass count, total, commit and date from the envelope's `currentEdition` for an exact ES5 selection, and keeps the full-run figures for the strict-only, ES2015 and overall selections and when an earlier edition bucket contributes. Run by `node --test` in the `Verify Test262 compiler-path and website IR controls` step of `.github/workflows/ci.yml`.
- `tests/issue-7551-ir-edition-scope.test.ts`, case group "#7551 gh calls survive one transient GitHub error": the HTTP/2 `stream error: stream ID 1; CANCEL; received from peer` failure is retried like the other network failures.
