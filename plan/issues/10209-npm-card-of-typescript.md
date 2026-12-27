---
id: 10209
title: "npm page: TypeScript's speed is measured, and its test counts say what they count"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [3994, 8054, 9021, 10048, 10139]
---

## Problem

The TypeScript card of the npm page (`benchmarks/results/npm-compat.json`, row of 2026-12-27 11:08Z) shows "Stack
limit reached" for both speed lanes, and "731 executed, upstream count 1761, 1706 skipped (unavailable infra)".

- The stack limit was the compiler's own, in the lane's child process. The limits of #10048 cover it on current main.
- The next measurement (run 52132021683, row of 16:47Z) then ends with `abort-body: 4 abort body(ies)`. The package's
  own compile lets code that js2 can't compile throw when it is reached (#9021); the speed lane refused the whole
  program for the same four functions (`require` of a computed name, `__filename`, `__dirname`), reached or not.
- 731 are cases, 1761 and 1706 are `it(...)` definitions. 55 definitions, most of them tables, make the 731 cases.

## Implementation Plan

- `src/benchmarks/prepared-compile.ts`: option `unsupportedCode: "throw"`, handed to `compileMulti`. Only a harness that
  checks the program's answers asks for it; the others still refuse.
- `scripts/generate-npm-compat-report.mjs`: the npm lanes ask for it. Their checksum against Node is the check.
- `website/components/npm-compat-chart.js`: definitions that did not run are a share of the definitions, in one place
  instead of three nested conditions.

## Acceptance criteria

- Both TypeScript lanes compile, answer as Node does and have a time. (Open, see below.)
- A program that reaches such code still fails its lane (`tests/issue-8054-prepared-benchmark-compile.test.ts`).
- The card names the unit of each count (`tests/issue-10067-npm-coverage-view.test.ts`).

## Result

Measured 2026-12-27 on `0fd663c28` plus `emitWat: false`, Node 25.9, 16 GB with swap, dynamic lane:

- `compilePreparedBenchmark` left `emitWat` at its default, so every benchmark also wrote its module as text, which
  nothing reads. It no longer does.
- The package and its driver compile in 1,071 s to 59 MB. The peak is a little above 13 GB, so 16 GB without swap are not
  enough (three runs were killed).
- `wasm-opt -O1` ends with a C++ exception after 199 s, and the lane takes the module as the compiler emitted it.
- The program throws while it starts, so there is no speed yet.

## Still open

- `sys` in `lib/typescript.js` asks `process.nextTick && !process.browser && typeof require !== "undefined"` to see whether
  it runs in Node. js2 gives a CommonJS file the global `process` on every target (`src/cjs-module-loader.ts`,
  `PROCESS_IMPORT`), so TypeScript calls `require("fs")`, which a program without a host does not have: "Cannot find module
  'fs'". A program of ten lines shows the same. In a browser bundle `process.browser` is true, and TypeScript then does
  without a file system. Either js2 does the same on targets without Node's files, or it has the `fs` that such a load
  needs. That decides for all packages, so it is its own change.
- The exception of `wasm-opt`, and the memory of the compile.
