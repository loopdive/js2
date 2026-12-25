---
id: 9449
title: "a call of the page costs 10 microseconds, and the DOM benchmarks are paused"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: runtime
language_feature: dom
goal: performance
sprint: current
related: [9168, 9298, 8053, 8054, 3904, 9426]
---

# The exchange between a program and its page

The four `dom/*` rows of the performance page have said "paused (#8053)" since the JS host went. With #9168 and #9298 a
program on the IR path reaches its page, on both backends, so the rows can run. They took 13 to 90 ms for 2,000 to
6,000 calls of the page, because each request and each reply was JSON text that crossed one code unit at a time.

## Implementation Plan

1. `page-abi.ts`: a request is a list of numbers. A value starts with one number that holds its tag and a count or the
   number of an object, a function or a known text. The first number of a request holds the operation and the object.
   `NaN` ends a request and answers the first number of the reply; `-1` asks for the next one. A short text crosses
   once, and later only its number does (4,096 at most in each direction).
2. The page's side of the line gets a module of its own, `src/runtime/page-line.ts`. `PageHost` keeps what is done on
   the page and no longer knows how a request arrives.
3. The program's side is `LINE` in `page-library.ts`. `toPage` reads the program's values first, which may run its
   getters. Only then are numbers sent, so nothing can interrupt a request.
4. `src/benchmarks/page-compile.ts` compiles a benchmark that uses `document` and starts it on a page. It shares the
   optimizer step and the checks with `compilePreparedBenchmark`, by way of `buildBenchmark`.
5. `benchmarks/harness.ts`: a definition may name its `page`. `pausedUntil` goes, since no suite uses it any more. The
   compile and the start of a Wasm lane move out of `runStrategy` into `startWasm`. Linear memory gets DOM rows too.

Quality criterion: one reader and one writer on each side, no JSON, no second build path for benchmarks.

## Result

2026-12-25, `benchmarks/suites/dom.ts`, milliseconds per run after warm-up, Node 25.7.0, x64 cloud box (head c4fc0c1479
of PR 9189 -> this change):

| row | calls of the page | WasmGC | linear memory |
| --- | --- | --- | --- |
| `dom/create-elements` | 2,001 | @@
