---
id: 10229
title: "The playground's benchmark measures optimized code"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: medium
sprint: current
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
goal: developer-experience
related: [10217]
---

## Problem

The Benchmark button optimizes the program before it measures, but a browser
cannot find the package `binaryen` by its name. The step was skipped every time,
and the button compared an unoptimized build with JavaScript.

## Implementation Plan

- `browser-binaryen.ts` tells `src/optimize.ts` where Binaryen is. The size of
  the optimized build (#10217) used that already; both share it now.
- `optimizer-worker.ts` optimizes the module that the page has, with the options
  that `js2wasm` has by default (before: `-O4`). A worker, because the page would
  stand still for seconds. It is 46 KB, as it needs no compiler.
- `stubs/binaryen.js`, which nothing uses, goes.

## Acceptance criteria

- The benchmark says that the optimization was applied, on both backends.
- Without Binaryen it still measures and says why it skipped the step.

## Result

A build of the website in Chromium on 4 cores, 2026-12-28, main 065101d8e, one
run each. Time of the Wasm side per iteration:

| Benchmark | WasmGC before | WasmGC after | Linear before | Linear after |
| --- | --- | --- | --- | --- |
| array | 23.3 µs | 21.2 µs | 29.3 µs | 24.0 µs |
| dom | 404 µs | 463 µs | 509 µs | 484 µs |
| fib | 2.0 ms | 2.6 ms | 2.8 ms | 2.8 ms |
| loop | 470 µs | 503 µs | 497 µs | 502 µs |
| string | 13.1 µs | 13.2 µs | 3.6 µs | 3.7 µs |
| style | 3.4 ms | 3.2 ms | 3.7 ms | 3.7 ms |

JavaScript's own times moved as much between the runs (fib 6.0 and 7.5 ms), so
only `array` is a hint of a gain. The step takes about 5 s for these benchmarks.
"Before" is the same build with Binaryen's file missing, which also shows the
second criterion.

`tests/issue-10217-optimizer-in-browsers.test.ts` covers the optimizer without a
`wasm-opt` program. That the page finds Binaryen was checked by hand: no test
opens the built website and clicks.
