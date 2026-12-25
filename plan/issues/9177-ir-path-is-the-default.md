---
id: 9177
title: "The IR path is the default of `compile` and the command line"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: feature
area: api
language_feature: n/a
goal: ir-full-coverage
sprint: current
parent: 8896
related: [8980, 9142, 8896, 9157]
loc-budget-allow:
  # 2026-12-25 (#9177): choosing the path in the four entry points, and the help and note of the command line.
  - src/index.ts
  - src/cli.ts
  - src/checker/index.ts
---

# #9177 — The IR path is the default

## Decision

Project lead, 2026-12-24 23:09 UTC: the IR path becomes the default now, for the next release after 0.72.0, although about
1,300 test262 files pass only on the direct path. What the IR path does not offer yet stays on the direct path until it is
ported. Size and compile time do not block it (23:00 UTC). This goes before step 1 of #8896; deleting the direct path is
not part of it.

## Implementation Plan

- **Which path:** `ir: true` insists on the IR path, `ir: false` on the direct one. Left out, `compileOnIrPath` gets the
  request and answers `lacks` where it needs what that path does not have; then the direct path compiles it.
- **What counts as a lack** is asked before the compile and never read from an error: options (`options.ts`, #9142), the
  targets, and what the checked program takes from its host (`host-needs.ts`): the page, clock, timers, `declare`d
  functions, modules outside the program, exports that carry no data.
- **One place decides:** `onChosenPath` in `src/index.ts`, for all four entry points. `compileFiles` and `compileProject`
  share the reading of the project (`resolveProject`).
- **The repository's own tools** that measure the direct path import `scripts/lib/direct-path.mjs`, and vitest sets
  `JS2WASM_DEFAULT_PATH=direct`: a test that names no path still tests what it was written for. The playground says
  `ir: false` until its examples run (thread of #8053).

## What gets worse

| What | Measured |
|---|---|
| test262 files only the direct path passes, without Temporal | about 1,300: of 3,073 candidates at cbb0964c, a random 600 at 9ac24ae032 had 254 that still fail |
| of these: a text run by `eval` / `Function` | 145 of 254 |
| a second realm | 59 of 254 |
| single cases | 50 of 254 |
| optimized size, nine playground programs | 3.2 times the direct path |
| compile time, the same programs | 2.4 times |
| speed, `-O3`: `Float64Array` loop / recursive `fib(32)` / string building | 1,741 / 72 / 80 ms, direct path 95 / 18.5 / 29 ms |

Temporal is no loss: a program that names it goes to the direct path.

## Result

`tests/issue-9177-ir-path-default.test.ts` compares the default with both named paths for every entry point, each option
and each need, and with programs that only look as if they had one.
