---
id: 11085
title: Await asynchronous npm speed tests
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: medium
task_type: performance
area: benchmarks
goal: performance
related: [11072, 10244, 9435]
assignee: ttraenkler/claude-npm-async-work
---

# Await asynchronous npm speed tests

Issue 11072 made the npm speed tests do real work, except where a package
answers promises: Prettier, stylelint, Tailwind CSS and Jest kept a call that
does nothing, webpack created a compiler but bundled nothing, and p-limit never
waited for its tasks. A timed batch could not await.

## Implementation Plan

One rule: **a batch is timed until its last call has settled.** A workload says
`isAsync`, and its function answers a promise of the number.

- The driver (`tests/dogfood/npm-compat-perf-specs.mjs`) awaits the calls one
  after the other. The batch export starts them. A second export answers the
  settled result, or throws what a call threw.
- A module has no host that runs its promise jobs. `TypedEntryExport.runsJobs`
  lets the wrapper of the second export run them, inside the timed section.
- `batchOf(exports)` makes one function of the two, so the code that measures,
  checks and profiles a batch does not know the difference. The C main of a
  native program does the same with `settled`.
- `measureStandalonePerf`, `compareSamples` and `packageBatch` await. One loop
  for Node is left where the generator had its own copy.
- The cold child awaits the result of the JavaScript program, in turns of the
  event loop.

Workloads: Prettier formats 70 lines, stylelint checks a style sheet with 5
rules, Tailwind compiles a theme and builds the CSS of 20 classes, Jest reads
the arguments of its command, webpack bundles three modules from memory, and
p-limit runs 20 tasks. The four old specs and their pairs of sources are gone.

Jest runs no tests here. Its runner starts processes and reads a project from
the disk.

## Acceptance criteria

- No spec but Acorn, which parses its own bundle, is anything other than a
  workload.
- A batch of promises gives Node's result on WasmGC, linear memory and native,
  and a rejected call fails the lane.
- Synchronous packages are measured as before.

## Result

Measured 2027-01-02 on the branch of issue 11072, on four cores that also ran
other builds. All answers equal Node's.

| Package | Build | Checked |
| --- | --- | --- |
| p-limit | WasmGC, linear memory, native | whole lane with cold runs: 0.07, 0.11 and 0.12 times V8's speed |
| Tailwind CSS | WasmGC, without wasm-opt | three inputs; compiled in 235 s |
| Prettier | WasmGC, without wasm-opt | three inputs; compiled in 340 s, so it joins the large graphs |

Prettier's answer was the length of the formatted text in that run. It is now
the sum of its characters. webpack's bundle is checked in Node only: js2 did
not get through its compile within the limits before this change.

esbuild only starts its own native program. Its row now gives this reason
(`unsupported` in a workload) in place of an exception from the program.

`tests/issue-10119-stylelint-default-export.test.ts` checked the deleted call
of stylelint. The test of issue 11072 compares its driver with Node instead.
