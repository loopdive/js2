---
id: 9840
title: "A program on a compiled library can be for linear memory"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: infrastructure
area: ir
goal: test262-conformance
sprint: current
parent: 8635
related: [8635, 8759, 9390, 9668, 9595, 9821]
# 2026-12-26: two lines ask the library for its bodies; the code is in library-bodies.ts and program-library.ts.
loc-budget-allow:
  - src/compiler.ts
---

# A compiled library for linear memory

The full test262 run compiles each program once for WasmGC and for linear memory (#9668), except the 7,960 files that
need Temporal or Intl. For WasmGC they are on a library that is compiled once (#8759, #9390). For linear memory each of
them compiled the library from its text again, which takes about 16 s alone and up to 49 s beside others. In the run that
ended on 2026-12-26 19:06 UTC, 2,127 failures of linear memory were the time limit, most of them in these two folders.

A finished module cannot be the library here. The linear backend gives out type numbers, table slots and addresses over
the whole program, and what a loop or a call may keep in memory is an analysis of the whole program.

## Implementation Plan

Measured on main 108535604 with PRs 9588, 9591 and 9593 (2026-12-26, container with 4 cores, Node 22.24). Of the 16 s of
a Temporal test from text, 11 s are everything before the backend's step, for a program that is the same each time.

- **`src/compiler/library-bodies.ts`** (new) stores the bodies of a library before the step of a backend, and puts them
  into a program on it. As plain JSON they are 130 MB and 235 MB of memory. The four million instructions have 81,000
  different ones without a body of their own, so each of those is stored once: 35 MB, and 112 MB for the whole library
  in memory. A test worker has 1 GB.
- **`presentLibrary`** keeps them where the compile of the library asked for `besideLinear`. A library that asks its host
  for the time (#9595) cannot: its slots are functions of WasmGC. The libraries in the npm package do not ask for it and
  stay as large as they are.
- **`lowerPreparedProgram`** puts the bodies into the program and lowers the whole for linear memory. The program itself
  is the one that WasmGC gets, so `besideLinear` works on such a library too, and `runPreparedIrPipelinePresentation`
  leaves it out only for a library without bodies.
- **The runner** prewarms the library with bodies and hands it to both targets.
- **Not done: only the functions a program reaches** (`reachedFunctions`, #9366). The start of the realm refers to every
  built-in, so 8,664 of 9,467 functions stay, and the step takes as long.

Acceptance: the same verdicts as from the library's text; the module beside WasmGC equal to that of a compile for linear
memory alone; the WasmGC module unchanged; a worker stays within 1 GB of heap. Quality: one place that knows the stored
form, and no second path through the lowering.

## Result

The runner over 53 of the 7,960 files (every 150th), both targets, three processes, one after the other in the same
container on 2026-12-26. All rows are the same: 53 pass for each target.

| | sum of compile and run time | slowest compile |
|---|---|---|
| today: WasmGC on the library, linear memory from text | 1,933 s | 61 s |
| now: both on the library | 1,089 s | 33 s |
| for comparison: both from text | 1,421 s | 66 s |

- One test alone takes 12 s for both targets, 6 s of it for linear memory. Most of those 6 s are the lowering of the
  whole library and its checks. A finished library for linear memory would save them, and needs fixed type numbers,
  table slots and addresses for what the library has.
- With `--max-old-space-size=1024`, nine compiles in one process keep 527 MB of heap.
- The library's file grows from 28 to 53 MB. It is an artifact of the run and not part of the package.
- The library's text names `Temporal` and `Intl` itself, so its compile brought both a second time, as the sources that
  a program with these names gets. The prewarm step now tells the compile that the library holds them. The file has
  53 instead of 63 MB, and its build takes 96 instead of 149 s (both at the same time in one container). The 53 files
  again, one run after the other: 801 instead of 930 s, all rows the same. The table above is from before this.
- Since #9821 and #9824 the time limit is no longer the reason: the full run of 611d14cef (2026-12-26 21:29 UTC) has 40
  files over the limit on linear memory, 37 of them of Temporal and Intl. Both targets took 53.9 machine hours there.
