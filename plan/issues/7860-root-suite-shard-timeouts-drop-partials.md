---
id: 7860
title: "Root-suite gate: a timed-out shard uploads no partial and the job still reports success"
status: in-progress
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
related: [6783, 7518, 3878]
---

# #7860 — A timed-out root-suite shard silently drops ~485 files

## Problem

`issue-tests-shard` (`.github/workflows/ci.yml`) runs `scripts/known-failures-gate.mjs` per shard and uploads the
partial the script writes at the very end. When the step hits its 100-minute `timeout-minutes`, the runner kills it
before the partial exists. The upload step then finds nothing (`if-no-files-found: ignore`). The step is
`continue-on-error` in seed mode, so the job reports **success**. The merged `issue-tests-gate` prints "on disk but
absent from the report (never run)" for every lost file, but its step is `continue-on-error` too, so nothing turns red.
The suite loses about 1/8 of its files per timed-out shard, and nobody sees it.

## Measurements (2026-12-06, the last 15 completed `push` runs of CI on main)

Duration of the "Run and gate root-suite shard N/8" step, in minutes:

| shard | median | max | runs at the 100-min limit |
| --- | ---: | ---: | ---: |
| 1 | 62 | 96 | 0 |
| 2 | 74 | 100 | 3 |
| 3 | 100 | 100 | 11 |
| 4 | 85 | 100 | 3 |
| 5 | 68 | 100 | 1 |
| 6 | 54 | 100 | 1 |
| 7 | 89 | 100 | 2 |
| 8 | 70 | 100 | 1 |

- Only 1 of those 15 runs uploaded all 8 partials.
- Run 47632766908 (main `3751db78`) lost shards 3 and 6: "has timed out after 100 minutes", then "No files were
  found with the provided path: issue-tests-partial-3.json". That is 970 files unscored.
- The medians add up to ≥ 602 minutes of shard time; shard 3's is truncated at 100, so the true total is higher.
  Eight shards therefore average ≥ 75 minutes even if perfectly balanced, so rebalancing alone cannot keep every
  shard clear of 100.

Other `continue-on-error` sites in `ci.yml` (none hides a timeout the same way, listed for review):

| line | job | step | effect |
| --- | --- | --- | --- |
| 667 | quality-lane | Fetch runs/index.json from baselines repo | benign network fetch |
| 963 | issue-tests-changed | Run changed issue test file (advisory) | advisory by design: a red changed file does not fail the job |
| 1107 | issue-tests-shard | Run and gate root-suite shard | **this issue** |
| 1166 | issue-tests-gate | download-artifact | a missing artifact is silent; the coverage check below must catch it |
| 1172 | issue-tests-gate | Gate the merged root suite | seed mode is advisory for the red set, but also swallows "cannot be scored" (**this issue**) |

## Implementation Plan

Changes in `scripts/known-failures-gate.mjs` and `.github/workflows/ci.yml` only. No baseline is added.

1. **Incremental partial.** `runFiles` already works in batches of 150 files. After each batch the gate rewrites
   `PARTIAL_OUT` from the results so far, marked `complete: false`. The final write sets `complete: true`. A kill
   mid-run therefore leaves the partial of every finished batch.
2. **Shard deadline inside the gate.** `KNOWN_FAILURES_DEADLINE_MIN` (set to 85 in CI, below the 100-minute step
   limit): once it has passed, no new batch starts. The files never run are recorded in the partial as `notRun`, and
   the script exits after writing it. A timeout then becomes a visible, scorable "not run" list instead of a lost
   shard.
3. **Loud coverage failure.** The merge treats a partial with `complete: false` or a non-empty `notRun` as an
   integrity failure. That joins the existing "missing partial" and "file absent from the report" failures. The
   gate writes `coverage=incomplete` to `$GITHUB_OUTPUT` whenever the run cannot be scored completely, and a
   following step without `continue-on-error` fails `issue-tests-gate` with `::error::`. Seed mode stays advisory
   for the red set only. These jobs are skipped on pull requests, and in merge groups the shards are cancelled, so
   this cannot block auto-enqueue (#3878). It turns red only on a push run to main, which is where it must.
4. **Shards: 8 → 12**, still round-robin. 602+ minutes over 12 shards is about 50 minutes per shard, against a
   deadline of 85. The matrix, `SHARD: n/12` and the step name change together.
- **Tests:** `tests/issue-7860-*.test.ts` (unit, on the exported functions):
  - a partial written mid-run carries the finished files and `complete: false`;
  - `mergeKnownPartials` reports an incomplete partial and a `notRun` list as integrity failures;
  - the deadline stops new batches and lists the remaining files as `notRun`.
- **Code-quality criterion:** one partial writer used by both the incremental and the final write, and no second
  coverage check: the new cases feed the existing integrity list.

## Out of scope

- Per-file durations for a duration-balanced split (a follow-up once partials record them).
- The red set itself (`plan/log/root-suite-red-2026-12-06.tsv`).
