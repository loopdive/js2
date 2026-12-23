---
id: 8456
title: "Linear memory runs the program passes"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: M
feasibility: high
reasoning_effort: high
task_type: performance
area: backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8446]
related: [8427, 8445]
origin: "Step 9 of #8379: linear memory gets the optimizations of the whole program"
---

# #8456 — Linear memory runs the program passes

## Problem

Acorn takes 92.70 ms on linear memory without the program passes and 51.62 ms with them, in one run where WasmGC takes
54.18 ms (experiment in #8446, 2026-12-22). After #8446 the passes read neutral operations, but the compiler runs them
for WasmGC only.

## Implementation Plan

- `src/compiler/prepared-lowering.ts`: the Prepared program goes through the passes first; then its backend takes it. No pass learns which
  backend follows.
- The passes expect the types as WasmGC validates them: every reference may be null (`widenNonDefaultableTypes`). Linear
  memory gets the same program. What the declared types said about null comes from the facts of #8445 where the program
  shows it; measure what the rest costs before anything is added for it.
- `src/backend/linear/static-image.ts`: a pass creates constants that read an earlier constant (`global.get`) and
  sequences filled with one value (`sequence.new`). Both get a test.

### Acceptance

- Acorn's corpus on linear: 23/23 files and 2/2 API cases. The 805 proving programs behave the same on both backends.
- Acorn on linear in the range of WasmGC, measured in one run with V8 and WasmGC. `benchmarks/suites` measured on both.
- Code quality: one pass pipeline; no backend condition in it.

## Result (2026-12-22)

`lowerPreparedProgram` sends every Prepared program without WASI through the passes and hands the result to its backend.
Nothing in the passes knows the backend. A WASI program calls its host, and the passes are for a closed module; it skips
them as before. With the passes linear memory also gets the profile of property reads (#7793), whose test runs on both
backends now.

**The types.** With the types as declared, linear memory took 78 ms: the pass for compact records stores null in a field
that is declared without null, so it declines. With the types output gives WasmGC it runs. So the flag that kept the
declared types for linear memory (`strictNull`) is gone. Facts about null come from the code (#8445). A variable declared
without null is refused, because it starts as null; output declares none.

**Acorn** parsing its own source, thread CPU in ms, 20 warm-ups, 15 blocks, Node 25.9.0, load average about 31, two runs
with the variants in opposite order. The prototype is the one of #8379.

| Variant | median, run 1 | median, run 2 | first parse | module compile | bytes |
|---|---|---|---|---|---|
| V8 | 10.21 | 7.26 | 36–40 | | |
| WasmGC | 47.95 | 46.60 | 445–450 | 17–19 | 2,979,579 |
| WasmGC, `wasm-opt -O3` | 46.04 | 43.45 | 195–201 | 15–21 | 2,755,572 |
| linear without the passes (#8445) | 90.79 | | 388 | 5 | 3,828,010 |
| linear | 51.03 | 51.21 | 271–317 | 5–6 | 4,196,119 |
| linear, `wasm-opt -O3` | 47.38 | 45.46 | 128–143 | 4 | 3,187,028 |
| prototype | 57.68 | 57.70 | 292–335 | 5–6 | 4,298,877 |
| prototype, `wasm-opt -O3` | 53.76 | 52.44 | 141–164 | 4–6 | 3,382,579 |

**Memory.** 20 parses in a fresh process: peak resident memory 354 MB on linear, 300 MB on WasmGC, 107 MB on V8. Linear
memory frees nothing yet: each parse adds 7.6 MB (17.6 MB without the passes). So the times for allocation are not final.

**`benchmarks/suites`**, not optimized, thread CPU in ms per run, median, load average about 40. `dom` is paused until
#8053. MB: the linear memory one run takes and never gives back,
an average over many runs.

| Benchmark | V8 | WasmGC | linear | linear / WasmGC | MB |
|---|---|---|---|---|---|
| array/find | 0.32 | 47.8 | 33.8 | 0.71 | 52.8 |
| array/forEach | 0.047 | 3.14 | 3.02 | 0.96 | 2.2 |
| array/indexOf | 1.29 | 629.2 | 421.1 | 0.67 | 319 |
| array/map-filter | 0.073 | 8.53 | 8.06 | 0.95 | 4.9 |
| array/push-pop | 0.92 | 55.6 | 49.7 | 0.90 | 21.2 |
| array/reduce | 0.74 | 82.0 | 54.3 | 0.66 | 24.8 |
| array/reverse | 6.65 | 2983.8 | 2115.6 | 0.71 | 638 |
| array/slice | 0.016 | 7.97 | 8.74 | 1.10 | 7.9 |
| array/sort-i32 | 0.63 | 68.6 | 53.1 | 0.77 | 35.8 |
| string/case-convert | 0.050 | 0.24 | 0.28 | 1.16 | 0.22 |
| string/concat-long | 0.003 | 0.011 | 0.012 | 1.14 | 0.03 |
| string/concat-short | 0.016 | 0.035 | 0.089 | 2.56 | 0.32 |
| string/includes | 0.017 | 0.036 | 0.035 | 0.96 | 0.02 |
| string/indexOf | 0.017 | 0.040 | 0.040 | 1.02 | 0.02 |
| string/replace | 0.079 | 0.17 | 0.21 | 1.23 | 0.29 |
| string/split | 0.32 | 4.99 | 6.71 | 1.35 | 7.9 |
| string/startsWith-endsWith | 0.33 | 0.80 | 0.84 | 1.06 | 0.01 |
| string/substring | 0.091 | 0.87 | 0.89 | 1.03 | 0.30 |
| string/trim | 0.16 | 0.91 | 0.95 | 1.04 | 0.31 |
| mixed/csv-parse | 0.39 | 3.37 | 4.47 | 1.33 | 4.8 |
| mixed/fibonacci | 0.12 | 0.62 | 0.72 | 1.16 | 0 |
| mixed/matrix-multiply | 0.27 | 20.1 | 19.5 | 0.97 | 16.8 |
| mixed/sieve | 1.00 | 114.7 | 96.1 | 0.84 | 33.9 |
| mixed/text-search | 0.29 | 2.10 | 1.91 | 0.91 | 0.03 |

- Linear memory is 10 to 34 % faster on most array benchmarks, and slower where a run mostly allocates short strings:
  `concat-short` takes 2.6 times as long.
- Both backends are far behind V8 on arrays: `push-pop` 60 times, `sieve` 115 times. That is the shared runtime, not the
  backend: an array element is a property like any other, with a descriptor object of its own. A profile of `sieve` on
  WasmGC spends about 80 % in defining, finding, reading and writing such properties, 2 % in turning an index into a string
  key, 7 % in the garbage collector. Dense storage for elements is the largest gain for general JavaScript, and it helps
  both backends.
- Compact records do not reach these benchmarks: none of the 24 modules has the type. The pass needs a program that also
  has a wrapper object (`new String(…)`) and reads keys in a loop, as Acorn does. `csv-parse` spends its memory on the
  ordinary form of small objects.
- `indexOf` fills the 4 GB of a linear memory after 13 runs. An allocator that frees memory is a precondition for real
  programs.

**Checks.** Acorn's corpus 23/23 and 2/2 on both backends; the WasmGC module is byte for byte the one of #8446, as are
the 805 proving programs, 40 string rows and 45 modules of the direct backends. The proving programs on both backends:
764 the same, 41 refused by both, 0 different. The review ran 267 random JavaScript programs through the passes: 243 ran
on both backends and agree with V8, the others end the same way on both. The tester of #8445 checks the lowering without
the passes: 4,500 random programs with 5 inputs each, 0 different.
