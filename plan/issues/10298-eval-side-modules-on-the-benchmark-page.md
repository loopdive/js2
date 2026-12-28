---
id: 10298
title: "The eval section tells known texts from run-time texts, and measures side modules"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: docs
area: website
goal: performance
related: [10248, 10218, 10099]
---

# #10298: eval of known texts, of run-time texts, and compiled side modules

## Problem

The project lead on 2026-12-28: the eval example should tell texts known at compile time from those known only at run
time. The latter can go to QuickJS or be compiled to a side module that is linked. The compile time and the run time of
that second way belong in separate figures.

`eval` itself only does the first of the two (#10218). A host with js2 can do the second: compile the text and link the
module, as the operating system demo does with files (#10099).

## Implementation Plan

- `benchmarks/side-module.ts`: the host. The program hands it a text through the exchange with its page
  (`src/runtime/page-line.ts`, unchanged). The side module is an `eval` of that text, which js2 now knows, so the answer
  is the one that `eval` gives.
- `scripts/generate-eval-benchmark.mts`: a third program, for WasmGC and linear memory. A native program cannot load
  modules. Compiling is timed in a compiler that has run before, for a new text each time; cold and warm are without it.
- `website/components/`: the column `compile`, and names that say when a text is known.
- `performance.html`, `index.html`: the two kinds of text, and the homepage's example shows both.

Quality: the columns of texts share one function. No compiler change.
Tests: `tests/issue-10248-eval-section.test.ts`, `tests/issue-10042-website-snippets.test.ts`.

## Result

Cloud machine with 4 cores, main d82a990f0, 2026-12-28, 10,000 turns, medians. V8: 1,334 to 1,422 µs cold, 55 to 58 µs
warm.

| Text | Target | Compile at run time | Cold | Warm |
|---|---|---|---|---|
| known at compile time | WasmGC / linear / native | none | 2,735 / 1,281 / 34 µs | 91 / 31 / 10 µs |
| run time, QuickJS | WasmGC / linear / native | none | 64,332 / 47,912 / 2,714 µs | 809 / 850 / 485 µs |
| run time, side module | WasmGC / linear | 1,404 / 1,631 ms | 10,340 / 8,828 µs | 44 / 70 µs |

All answers equal V8's. A side module built with wasm-opt takes about 4 s to compile and with LLVM about 8.5 s, a
`quick-build` about 0.9 s, but that one runs at less than half the speed. So the section takes the build without
optimizers.
