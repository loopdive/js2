---
id: 10248
title: "The benchmark page measures code from eval with QuickJS on demand"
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
related: [10216, 10218, 10227]
---

# #10248: code from eval, measured with QuickJS on demand

## Problem

#10216 took the section "Code from eval" off the benchmark page until js2 links QuickJS. Since #10218 it does. The
homepage still says that code which only exists at run time is not supported.

## Implementation Plan

- `scripts/generate-eval-benchmark.mts`: measures by hand, not in CI, because each module with QuickJS takes about a
  minute to build. Two programs that differ only in their text: one that js2 works out, one that names the number of
  turns and so exists at run time only. Three targets, against V8 with the same program. It reuses `measureCold` and the
  C `main` of the native benchmarks. The other benchmarks' compile step (`compilePreparedBenchmark`) links no engine, so
  this one takes the public `compile()`.
- `benchmarks/cold/child.mjs`: gives a module the clock that QuickJS asks its host for.
- `website/components/benchmark-speed-data.js`, `benchmark-programs.js`: the file as rows, like every other series.
- `performance.html`, `index.html`: the section, and three texts of the homepage. QuickJS is a part that js2 links on
  demand, not a competitor.
- `runtime-eval-engines.json` goes: it compared engines that js2 no longer has.

Quality: one row function and one section entry, no new column or attribute. Tests:
`tests/issue-10248-eval-section.test.ts`.

## Result

Cloud machine with 4 cores, main 19fa54688, 2026-12-28, 10,000 turns, medians. The native programs needed #10227, applied
for the measurement only. V8: known text 1,287 µs cold and 55 µs warm, run-time text 1,236 and 49.

| Text | Target | Cold | Warm | Size |
|---|---|---|---|---|
| known | WasmGC | 2,473 µs | 66 µs | 123 kB |
| known | linear memory, LLVM | 1,193 µs | 24 µs | 256 kB |
| known | native | 30 µs | 9.9 µs | 113 kB |
| run time | WasmGC | 59,829 µs | 715 µs | 1.5 MB |
| run time | linear memory | 46,355 µs | 745 µs | 2.1 MB |
| run time | native | 3,197 µs | 711 µs | 3.1 MB |

All answers equal V8's. LLVM refuses a module with QuickJS because it has two memories.
