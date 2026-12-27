---
id: 10056
title: "The benchmarks compare WasmGC, linear memory and native, side by side or one at a time"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
goal: performance
related: [9235, 9357, 9435, 9904]
---

# #10056: benchmarks for all three targets

## Problem

js2 compiles to WebAssembly with garbage collection, to WebAssembly with linear memory and to native programs. The
website's benchmarks show the first two mixed together, and no published series measures native programs. A visitor who
cares about one target cannot look at that one alone.

## Implementation Plan

- **One native lane for all series**, `src/benchmarks/native-program.ts`: the module that `js2 --native` would
  translate, with a C `main` that times one export. The program measures itself, so no figure contains the start of a
  process, as in the lanes of Node.js and Wasmtime. `buildExecutable` takes that `main` in place of the command's.
- **Micro benchmarks** (`benchmarks/harness.ts`) and **Acorn** (`scripts/generate-acorn-benchmark.mjs`) get the lane,
  cold and warm. The programs for a web page (`dom/*`) have none, because a native program has no page.
- **Filter** `<benchmark-targets>` above the benchmarks of the homepage and of the benchmark page: All, WasmGC, Linear
  memory, Native. The names come from `t262ViewState.BACKENDS`, as on the conformance pages. The choice is in the URL
  (`?target=native`) and goes along to the benchmark page.
- A series that has no figure for the chosen target says so. Other runtimes stay beside a target, but not alone.
- The medians of a section compare its targets over the same programs.
- Quality criterion: one place decides which lanes a target shows (`lanesFor`), and one function writes a measured row.

Not in this issue: Octane for linear memory and native. It changes `benchmarks/octane/` and `package.json`, which the
removal of the old compiler (PR 9719) changes too, so it follows after that. The npm packages have no native lane yet.

## Result

`npx tsx benchmarks/run.ts` and the Acorn generator, run 2026-12-27 on a busy 4-core container at c81924d3a. The
published figures come from `benchmark-refresh.yml` after the merge.

| Acorn parses its own source | cold | warm |
| --------------------------- | ---: | ---: |
| JavaScript, Node.js         | 84 ms | 7.0 ms |
| Native                      | 20 ms | 12.3 ms |

The median micro benchmark (24 programs) takes 1/1.9 of V8's time as a native program, warm.

One older test failed on main before this change and is repaired here, because it names the lanes too:
`tests/issue-3904.test.ts` used a program that the compiler no longer refuses.
