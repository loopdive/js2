---
id: 7901
title: "Root-suite shard 11/12 runs 115 min: contiguous slicing piles the heavy files into one shard"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
related: [7860, 7894, 7904, 7518, 7014]
---

# #7901 — Root-suite shard 11/12 runs 115 min

## Problem

The post-merge root-suite detector (`.github/workflows/issue-tests.yml`, `scripts/issue-tests-gate.mjs`) runs shard
11/12 right up to its deadline. On #7927 (run 47704528116, job 146255897952), the shard hit its deadline after
115 min, with 68 files not run. The suspicion was a file that hangs in the parallel pass.

## Measurements

- **It is not a hang.** In the #7927 job, pass 2 was still finishing files 13 s before its 30-minute batch timeout.
  "3 in flight" is all three vitest workers busy when the batch was killed. Main's scheduled run 47697657627 job
  146248102337 passed all 150 files of the same batch in its next pass. No `timeout` or `worker died` row appears
  in either partial.
- **Local run of batch 2 of shard 11** (150 files, `--pool=forks`, 4 cores like the runner, main `200435183a`,
  2026-12-07): 32 min 15 s wall time and 5,108 s of file time. No file hung. The slowest were
  `issue-7350-b3e-number-radix` (396 s), `issue-7354-o2-accessors` (282 s),
  `issue-7294-builtin-proto-member-provider` (201 s) and `issue-7350-b3a-realm-wrapper-constructors` (193 s).
- **Shard job times on main** (run 47697657627):

  | shard | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
  |---|---|---|---|---|---|---|---|---|---|---|---|---|
  | minutes | 58 | 69 | 17 | 71 | 19 | 46 | 43 | 56 | 41 | 28 | 115 | 61 |

  15 of shard 11's 115 minutes went to #7518 bisection: an `onTaskUpdate` RPC timeout was re-run over 75 files and
  never located.
- **Cause:** `issue-tests-gate.mjs` had its own `shardSlice`, which cut the sorted population into contiguous
  ranges. The dense run of heavy `issue-73xx` prepared-path files landed in one shard. `known-failures-gate.mjs`
  already shards the same population round-robin, for exactly this reason ("spreads slow neighbours apart").
- **Spread of the measured batch:** its 85 min of file time all fell in shard 11. Round-robin spreads it at 3 to
  12 min per shard. This is computed from the local timings above, not from a CI run.

## Implementation Plan

- `scripts/issue-tests-gate.mjs`: delete the local contiguous `shardSlice` and import the round-robin one from
  `known-failures-gate.mjs`. This removes the duplicate. A bad `SHARD` now throws known-failures-gate's error
  instead of exiting 2, so the step still fails.
- `scripts/known-failures-gate.mjs`, `locateErrorFiles`: cap each bisection run at
  `min(budget left, untilDeadlineMs())`, so bisection never runs past the shard's deadline (#7904 review L1). A run
  that is refused this way reports "budget spent", like a spent budget does.
- **Acceptance:**
  - `tests/issue-7901-root-shard-balance.test.ts` fails on base and passes on head.
  - `issue-7014`, `issue-7014-integrity` and `issue-7860` stay green.
  - Code quality: one shared slice function, no new helper.

## Not done here

- **Serial re-run timeout.** `KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC` defaults to 180 s, but
  `issue-7350-b3e-number-radix` runs for 396 s on its own. If a batch timeout catches that file in flight, its serial
  re-run scores it red with `timeout` although it would finish. Round-robin makes this less likely, because it lowers
  each batch's wall time. Raising the default is a separate decision.
- **An RPC timeout from a slow file.** On Node 25.9.0, `tests/issue-7372-annexb-script-block-functions.test.ts` passes
  29/29, but vitest reports an unhandled `[vitest-worker]: Timeout calling "onTaskUpdate"` after about 132 s and the
  run exits 1. It reproduces when the file runs alone on main `ae433d4c` (T-main-red measured this, 2026-12-07). The
  file blocks its worker past vitest's RPC timeout, which is the kind of unattributed error #7518 bisection then
  re-runs. It is the same class of follow-up as the 396 s file above: split the file, or raise the RPC timeout for
  this suite.
- **`git bisect` stops on `website/public/acorn/acorn.wasm`.** Its Git LFS state changes across main's history: the
  worktree holds the real binary where some commits expect an LFS pointer. So `git bisect run` aborts with "Please commit
  your changes" on the first checkout across that boundary. The workaround used for #7912 and #7913 was a manual
  first-parent bisection with `git checkout -f`. A sturdier fix (a `.gitattributes` or LFS cleanup, or a
  `scripts/bisect` helper that forces checkouts) is a separate decision.

## Result

Shipped as described in the Implementation Plan. The shard times will be measured on the first scheduled run after
merge.
