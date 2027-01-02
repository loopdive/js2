---
id: 11100
title: "npm page: speed rows for TypeScript, webpack and jsdom, one target after the other"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: tooling
goal: performance
related: [10484, 10576, 10926]
---

# npm page: speed rows for TypeScript, webpack and jsdom, one target after the other

The npm page shows no speed for TypeScript and webpack on three of the four lanes: "left the machine less than 512 MB of
memory". The first lane, one compile for WasmGC, works. The other three share one process that lowers the program for
WasmGC and for linear memory (#10576), and both together do not fit into the 16 GB of a CI runner.

## Implementation Plan

- `compileTargets` in `scripts/generate-npm-compat-report.mjs`: for a package whose catalog entry says `tightHeap`, each
  target gets a process of its own (`compileInOwnProcess`, #10484), one after the other. All others keep the shared
  compile. The budget of the lane already covers two compiles.
- jsdom has no speed at all: its entry compiles only as a quick build, and the lanes did not ask for one, with a limit of
  15 minutes. They now take `prefer` and the limit from the catalog, as the entry does (27 minutes in CI).
- A lane stops wasm-opt when a quarter of its budget is left. For TypeScript that is after 34 minutes, and its compile
  takes 36, so the published row is not optimized. The reserve for measuring is now at most 5 minutes.
- `measureSharedTargets` removes the compile times only where the compile was shared.
- Acceptance: no package is named in code, the catalog decides; a target that does not fit no longer takes the other one
  with it.

## Result

- One target alone is known to fit: CI compiles TypeScript for WasmGC in 36 minutes and jsdom's entry as a quick build in
  27. TypeScript, webpack and jsdom for linear memory alone are measured for the first time by the next refresh.
- clsx, sent through the new path on purpose, is measured on WasmGC, linear memory and as a native program.
- jest shares `tightHeap`, so its targets are compiled one by one as well. Its rows fail for another reason, an exception at
  the start of the program, which this does not change.

Test: `tests/issue-10576-shared-npm-targets.test.ts`, the two cases with #11100.
