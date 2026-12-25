---
id: 9322
title: "The merge queue stops a PR that makes Octane or Acorn much slower"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: performance
related: [874, 7563, 7986, 9112]
---

# #9322: the merge queue stops a PR that makes Octane or Acorn much slower

## Problem

No check looks at the speed of the code the IR path emits. On 2026-12-24 PR 8951 (a timer library that is linked when a
program names `window.setTimeout`) doubled the time of Octane's richards and deltablue on main. It was found by hand,
hours later. `benchmark-refresh.yml` measures small playground programs, neither Octane nor Acorn.

## Implementation Plan

- `benchmarks/speed-guard/`: compile each program with the compiler of the base commit and with the one in the working
  tree, then time both builds in turns on the same machine. No stored numbers, so runners of different speed do not
  matter.
  - `programs.mjs`: richards, deltablue, crypto, raytrace, navier-stokes, splay, and Acorn parsing itself on WasmGC and
    on linear memory. Drivers and options come from `benchmarks/octane/driver.mjs` and `tests/dogfood/`, which the
    existing harnesses share from now on instead of holding copies.
  - `compile.mjs`, `time.mjs`: one child process each. `verdict.mjs`: the pure rules. `run.mjs`: puts them together.
- A build with the same bytes as before is not timed. A program the base cannot compile or run is not compared. A program
  that only the new compiler breaks fails.
- `ci.yml`: a lane `speed` of `quality-lane`. It is part of the required check `quality`, needs no new rule in the
  repository settings, and `auto-park` holds the PR it names. It does nothing when `src/` did not change, and on main.
- `speed-regression-allow:` in the PR's own issue file accepts a loss, with a reason (`- richards # <date>: <why>`).

Acceptance: PR 8951 fails, the same code never fails, the queue does not wait for the lane.

## Limits and noise

Measured on 2026-12-25, 4 cores, Node 25.9.0, Wasm as the compiler emits it (no wasm-opt).

- **A single round is not enough.** About one process in four runs the very same richards up to 1.5 times as long, from
  start to end. So a build is judged by its fastest round. Two rounds clear a program, a suspicious one gets up to six.
- **Same code against itself:** 80 comparisons (8 programs, 10 each, two at a time on the machine). None failed, all were
  cleared after two rounds, the largest difference was 1.21. The limit is 1.25.
- **Small losses pass.** Several PRs that each cost 10 % add up unseen. The guard is for the large ones.

## Checked with the PRs that slowed Octane

Merge commit against its first parent, times are the fastest run.

| PR | richards | deltablue | the other six | Verdict |
|---|---|---|---|---|
| 8951 | 1.56 to 3.06 ms | 3.03 to 6.34 ms | up to 1.17 times as long, Acorn same bytes | failed |
| 8913 | 3.59 to 3.14 ms | 6.11 to 6.61 ms | up to 1.10 times as long | ok |

PR 8913 costs time only together with the sealed structs of PR 9179, which were not on main. From then on the guard sees
such a change.

These two runs still used the first rule (one round clears, limit 1.2).

Found on the way: Octane's crypto does not compile on main since PR 8958 (`br.label ... targets no enclosing
loop/block/switch label`). Until that is repaired, the guard reports crypto as not compared.

## Cost

One runner per queue entry whose `src/` changed: about 3 minutes here for compiling (16 compiles, one per core) and
timing, next to a test262 run of about 15 minutes.
