---
id: 10217
title: "Show the size of the optimized build in the playground"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: medium
sprint: current
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: developer-experience
related: [10042]
---

## Problem

The playground compiles without the optimizer, keeps the names of all functions
and sets the program up so that it can be started later. The sizes it shows are
those of that build: 32.7 KB for `console.log("hello")`, for which `js2wasm`
writes 777 bytes.

## Implementation Plan

- `website/playground/optimized-build.ts` compiles the program again with the
  options that the command line has by default and measures the result. It runs in
  the worker of the website's snippets, now `compiler-worker.ts`: a second worker
  script would bring one more copy of the compiler (17 MB).
- `optimized-size.ts` is the page's side: one measurement at a time, ended by a
  new compile and paused while the benchmark runs.
- The tree map's info bar shows the size and the compressed size, the tab of the
  `.wasm` file the compressed one.
- `src/optimize.ts`: without a `wasm-opt` program, Binaryen's module refused every
  WasmGC module, because it read it before it was told the features. It also
  lacked the present name of the feature for saturating conversions, which
  programs on linear memory need. The list of features is a function of its own
  now.

## Acceptance criteria

- The size shown is within 1 % of what `js2wasm` writes, on both backends.
- The page does not wait for it.

## Result

A build of the website in Chromium on 4 cores, 2026-12-27, main 256cf2997:

| Program | Playground's build | Shown as optimized | `js2wasm` writes |
| --- | --- | --- | --- |
| hello, WasmGC | 32.7 KB | 774 B | 777 B |
| hello, linear memory | 52.8 KB | 16.3 KB | 16.4 KB |
| calendar, WasmGC | 451.7 KB | 348.5 KB | 348.3 KB |
| calendar, linear memory | 654.5 KB | 477.4 KB | 477.2 KB |

- The size comes 14 to 17 s after the calendar is drawn, that of a small program
  after 2 s. The calendar compiles as fast as before (5.0 s before, 5.5 s after,
  within the spread of single runs) and is on the page before the measurement
  starts its work.
- The first measurement loads the worker (5.2 MB compressed) and Binaryen
  (2.7 MB), so phones leave it out.
- Compressed, the optimized calendar for linear memory is larger than the other
  build (135.4 against 131.3 KB). `js2wasm` gives the same (138,345 bytes).
