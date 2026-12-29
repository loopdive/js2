---
id: 9171
title: "The website's benchmark charts update again"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: performance
related: [1483, 3898, 3915, 3988, 6664, 6979, 8054]
---

# #9171: the website's benchmark charts update again

## Problem

`Refresh Benchmarks` has had no successful run since 2026-11-13 20:46Z, and the published artifacts are from 17:06Z of
that day (`benchmark-manifest.json`). Three causes, one behind the other (job logs of 23 failed runs, 2026-11-14 to
2026-12-24):

1. **`performance.now()` was the constant 0 in WASI programs.** `tryEmitStandalonePerformanceNow` answered before the
   branch that calls `clock_time_get`. Its guard `!ctx.standalone` went away when #6979 S7 folded the `standalone`
   field (PR 7226, merged 2026-11-14 03:25Z). The Wasmtime warm lane times itself with `performance.now()`, got 0 and
   stopped the run: `Wasmtime warm did not return a positive per-call time: "0\n"`. Any WASI program was affected.
2. **`mixed/matrix-multiply` was refused as impossibly fast** (#3898: less than 1 ns per operation), sometimes on one
   lane, sometimes on all three, V8 included.
3. **A finished measurement was thrown away when main had advanced.** Main now advances several times per
   measurement, so repairing 1 and 2 alone would have published almost nothing. The runs of 18:04Z and 20:46Z on
   2026-11-13 were green and published nothing. #3988 describes the same livelock in the npm-compat workflow.

## Is matrix-multiply really that fast?

Yes. Measured on Node 25.7.0, x64 cloud box, 2026-12-25, with `N` = 50 and 100, returning `c[0]` or the sum of all
elements of `c`:

| Program | V8 | WasmGC | Linear |
|---|---|---|---|
| N = 50, returns `c[0]` | 0.193 ms | 0.118 ms | 0.133 ms |
| N = 50, returns the sum | 0.206 ms | 0.132 ms | 0.103 ms |
| N = 100, returns the sum | 6.66 ms | 1.22 ms | 1.18 ms |
| N = 50, inner loop removed | 0.055 ms | 0.024 ms | 0.021 ms |

The time grows with N³, needing every element does not change it, and without the inner loop it falls to a fifth. A
core retires several instructions per cycle, so one multiply-accumulate in 0.3 to 1 ns is plausible. The 1 ns floor was
written for string and array builtins.

## Implementation Plan

- `standalone-unavailable-globals.ts`: one function, `tryEmitPerformanceNow`, answers for both targets. The second
  branch in `call-namespace-static.ts` goes away.
- `benchmarks/report.ts`: `plausibleFloorNs` replaces three copies of the floor formula. A declared `minNsPerOp` now
  wins also when it is lower. `mixed/matrix-multiply` declares 0.15 ns and returns the sum of all elements, so the
  comparison with V8's result notices a part that an engine drops.
- `benchmark-refresh.yml`: measure the newest main, replay the artifacts onto the main of the moment, up to five
  times, and fail when somebody else published in between. The list of files comes from the validated snapshot instead
  of two copies in the workflow. The merge-queue gate (#3915) stays: at most one push into a busy queue per 6 hours.

## Acceptance criteria

- [x] A WASI program's `performance.now()` reads the monotonic clock (`tests/issue-9171-benchmark-refresh-publishes.test.ts`).
- [x] The promotion step, run as written, lands on an advanced main, replays after a lost race, and does not overwrite
      artifacts of another run (same file).
- [x] The plausibility check still refuses a collapsed matrix-multiply (`tests/issue-3898.test.ts`).
- [x] `refresh:benchmarks`, `refresh:benchmarks:wasmtime`, `package` and `validate` pass in a cloud box.

## Pages when the queue defers a benchmark commit (2026-12-28)

The [09:04 UTC refresh](https://github.com/loopdive/js2/actions/runs/52262320328) measured Native Acorn
successfully and validated 21 artifacts. The queue gate deferred its commit after 45 minutes. The resulting
Pages deploy still copied the 00:39 snapshot from the checkout, including the old Native failure.

On each Pages build, compare the last successful main refresh with the committed manifest. Use a newer complete
snapshot in the build checkout only. Require a same-repository main run, a measured revision on the deployed
first-parent history, and the lifecycle's full file and hash validation. Keep the queue gate for writes to main.

Verified locally with the artifact of run 52262320328. All 21 artifacts validated. Native Acorn measured
23 ms cold and 16 ms warm, which the chart reads as 2.55× and 0.54× relative to Node. A second snapshot from
run 52275060602 independently validated with 27 ms and 19 ms. The latter was still waiting for the queue gate.
All 120 tests in the lifecycle, promotion, queue gate, redeploy and runboxed suites passed.
