---
id: 10089
title: "Octane is measured for linear memory and native too"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: performance
related: [874, 9435, 9484, 10056]
---

# #10089: Octane for linear memory and native

## Problem

The website's benchmarks can show one target or all of them (#10056), but Octane is only measured for WasmGC.

The first benchmark refresh with the native lane of #10056 (run 52104754084, 2026-12-27) also stopped: the guard against
collapsed loops (#3898) refuses everything under 1 ns per operation, and the native programs of `array/map-filter` and
`mixed/sieve` take 0.70 ns.

## Implementation Plan

- Floors of their own for these two, and a lower one for `mixed/matrix-multiply` (0.21 ns). The work is real: every
  result equals JavaScript's, and the time grows with the size of the input (measured with 1, 2 and 4 times the size).

- `benchmarks/octane/run.mjs` gets the lanes `ir-linear` (the js2 worker with another target) and `native`
  (`worker-native.mjs`). The native lane turns the module of `ir-linear` into an executable with
  `src/benchmarks/native-program.ts`, so a program is compiled once for both.
- `publish.mjs` writes a row per program and target. The history keeps the target too; a run from before names none and
  counts as WasmGC, so the trend goes on.
- `benchmark-lifecycle.mjs` tells the rows apart by program and target.
- Quality criterion: a table of workers in `run.mjs` in place of conditions per lane, and one function for the figures
  of a row (`runFigures`).

Tests: `tests/issue-9484-octane-history.test.ts`, `tests/benchmark-lifecycle.test.ts`, `tests/issue-3898.test.ts`.

## Result

`pnpm run refresh:benchmarks:octane` on a 4-core container, 2026-12-27, at b16cd780a plus this change. Warm speed relative
to V8 (1 is as fast). The published figures come from `benchmark-refresh.yml` after the merge.

| Program      | WasmGC | Linear memory | Native |
| ------------ | -----: | ------------: | -----: |
| Richards     |   0.73 |          0.41 |   0.69 |
| DeltaBlue    |   0.35 |          0.22 |   0.47 |
| Crypto       |   0.75 |          0.58 |   0.54 |
| RayTrace     |   0.65 |          0.51 |   1.39 |
| NavierStokes |   0.59 |          0.48 |   0.76 |
| Splay        |   0.73 |          1.53 |   2.18 |
| RegExp       |   0.21 |          0.21 |   0.37 |
| EarleyBoyer  |   0.07 |          0.06 |   0.15 |
| Box2D        |   0.02 |          0.03 |   0.05 |

zlib, CodeLoad and Typescript stop with an error for every target, and Mandreel reaches the compile limit of 600 s, as
before for WasmGC. The two new lanes make the refresh longer; Mandreel alone adds the 10 minutes of its limit.
