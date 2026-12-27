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
   once, and later only its number does (4,096 at most in each direction). A lower number starts a request and drops
   what a request that ran out of stack left behind.
2. The page's side of the line gets a module of its own, `src/runtime/page-line.ts`. `PageHost` keeps what is done on
   the page and no longer knows how a request arrives.
3. The program's side is `LINE` in `page-library.ts`. `toPage` reads the program's values first, which may run its
   getters. Only then are numbers sent, so nothing can interrupt a request.
4. `compilePreparedBenchmark` takes `usesPage`: the package's own compile joins the page library to the program, on the
   same Prepared path, and the module may import the exchange with the page. All other steps are shared.
5. `benchmarks/page.ts` holds the mock document and starts a module on it. The warm lanes, the JavaScript baselines and
   the cold child process (#9435) use the same one.
6. `benchmarks/harness.ts`: `pausedUntil` goes, since no suite uses it any more. The compile and the start of a Wasm
   lane move out of `runStrategy` into `startWasm`. Linear memory gets DOM rows too.

Quality criterion: one reader and one writer on each side, no JSON, no second build path for benchmarks.

## Result

2026-12-25, the programs of `benchmarks/suites/dom.ts`, fastest of the last samples after 60 runs, milliseconds per run,
Node 25.7.0, x64 cloud box (head c4fc0c1479 of PR 9189 -> this change):

| row | calls of the page | WasmGC | linear memory |
| --- | --- | --- | --- |
| `dom/create-elements` | 2,001 | 14.0 -> 3.6 | 21.3 -> 6.2 |
| `dom/set-attributes` | 6,000 | 48.1 -> 8.1 | 62.6 -> 9.8 |
| `dom/read-attributes` | 3,000 | 21.6 -> 5.6 | 31.1 -> 5.6 |
| `dom/modify-text` | 2,000 | 12.8 -> 3.2 | 17.6 -> 4.2 |

A call of the page costs 1.4 to 3.1 microseconds instead of 6 to 11. The JavaScript lane takes 0.05 to 0.13 ms, because
it calls the mock objects without any boundary, so these rows stay far behind V8. In a profile the rest is spread over
the program's dynamic calls, the host's object tables and the garbage collector.

A review with fresh context broke the first version in four ways: bytes in a program without a use for them, a request
that ran out of stack, a second instance on the same imports, and bytes that the page gave away. In the first three, the
two sides then counted their texts differently. Texts now cross with their number, and the sender uses it only once it
knows that the other side read the text. A second instance on the same imports is refused with a message; callbacks
never worked for it.

`tests/dom-containment.test.ts` fails in four cases with and without this change.
