---
id: 9564
title: "Code that many places repeat is compiled once per place, so a first run waits for V8"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [8094, 8757, 9059, 9205, 9435, 9633]
assignee: "ttraenkler/cold-start"
---

# #9564: repeated `if` arms become one function

## Problem

In a fresh process js2's programs take 1.2 to 7 times as long as the same JavaScript, also where they are close to it or
faster once warm. V8 compiles a WebAssembly function when it is first called, on the thread that calls it, and that is the
largest part of the time (system profile of a first run, Node 25.9, 4 cores, main 552b9ba5a3, 2026-12-25):

- cookie: more than half of all samples lie in V8's baseline compiler;
- Octane regexp: about 200 of 420 ms, one function has a body of 213 KB;
- Acorn: about 40 ms on either backend, box2d 40 ms, crypto 14 ms.

There is that much code because an operation whose operand types are unknown writes all its cases at every place. Many of
these copies are equal, or differ only in the locals and the constants they use.

Splay is the exception: most of its first run is V8's garbage collector.

### Tried and dropped

| Idea | Cold |
|---|---|
| wasm-opt levels 1, 2, 4 and `z` | no clear difference; regexp gets slower with any |
| Arms of 40 or 100 instructions that occur once move out too | no clear difference |
| Smallest shared arm of 12 instead of 24 instructions | no clear difference |
| The pass before the property passes, in place of `outlineFailureArms` | Acorn not faster, warm 4 % slower |
| Sharing arms that save less than 200 instructions in all | Acorn 0.8 % smaller, a recursive `fib` 8 % slower |
| Helper names that wasm-opt must not inline | cold the same, Acorn warm 9 % slower |

## Implementation Plan

| Module | Change |
|---|---|
| `src/wasm/physical/shared-arms.ts` | new pass `shareArms` on code in columns: the arms of an `if` with equal code become one function |
| `src/wasm/physical/packed-lists.ts` | takes `firstPosition` (from `cold-branches.ts`) and `readsIncoming` (from `outline-inlined-guard-miss.ts`), which the pass needs too |
| `src/wasm/model/instruction-walk.ts` | `codeText`, which `cold-branches.ts` and `outline-cold-regions.ts` each had as private code |
| `tests/helpers/wat-functions.ts` | `watFunction` shows shared code where the function calls it, so tests on one function's text keep their meaning |
| `src/compiler/prepared-lowering.ts` | the pass runs behind all others, before `shareLocals`, for both backends |
| `src/backend/wasmgc/program/cold-branches.ts` | `outlineRelationalMissArms` and `outlineBuiltinArms` go: they are special cases of the new pass |

An arm moves when it neither branches out, returns, nor holds a handler, and when no other code uses the locals that it writes.
Locals that it only reads become parameters. Immutable globals and numbers that go to a call may differ between the places
and become parameters where they do. The largest arms come first; the pass repeats, because a shared arm can hold others.
An arm that makes an object which is free at the end of its function (#9205) stays. A map for truthiness counts the branches of
named functions, so nothing is shared there.

`outlineFailureArms` stays. It runs before the property passes, which make copies of functions.

Acceptance:

- programs answer the same on both backends;
- no program of the speed guard gets slower once warm;
- code quality: one new pass of about 300 lines, no copy of a helper.

## Result

Node 25.9.0, 4 cores, 2026-12-31, main `f1651b61cb` against this branch, fresh processes in turns. "Cold" is loading,
starting and the first run, for Acorn the first parse of itself only; medians in ms.

| Program | V8 | Cold before | Cold after | Module before | Module after |
|---|--:|--:|--:|--:|--:|
| regexp | 50 | 274 | 184 | 1319 kB | 970 kB |
| Acorn, WasmGC | | 144 | 125 | 1184 kB | 1102 kB |
| Acorn, linear memory | | 109 | 102 | 1630 kB | 1545 kB |
| crypto | 12 | 27.4 | 27.8 | 908 kB | 870 kB |
| earley-boyer | 28 | 126 | 125 | 617 kB | 595 kB |
| navier-stokes, box2d, splay, raytrace, deltablue, richards | | | within the noise | | 0 to 5 % smaller |

Nearly all of the gain in regexp comes from 533 calls of `replace` and the like, each of which wrote the same four arms.

Warm: `pnpm run check:speed` reports nothing regressed. Its two largest differences, splay 1.14 and Acorn on WasmGC 1.08
times as long, are noise: repeated in turns, splay takes 0.60 and 0.61 ms (25 processes each) and Acorn 16.5 and 16.6 ms
(15 processes each). Compiling Acorn takes 28.4 instead of 27.9 s.

2,245 tests in 225 files that read emitted code or use the passes: 47 fail, and the same 47 fail on main.

## Review

Two reviews with fresh context. The first, on a version for instruction objects (2026-12-26), found two ways to a wrong
module with hand-built input: a list object that two functions hold, and one list in places of different result types.

The second, on the version for columns (2026-12-31), ran hand-built and 250 random modules. Fixed, each with a test:

- on linear memory a shared arm gave a temporary object back while its caller still read it: ordinary JavaScript with three
  `n > 0 ? new D(…) : null` in one function answered wrongly;
- a number and the global with that index counted as the same constant;
- arms that hold a nested list twice, but in different places, counted as equal;
- shared functions did not say that they are lowered from source (`ofProgram`), so linear memory did not collect behind them;
- two runs of the pass could give two functions the same name;
- a third copy of the question whether code reads a local before it writes it.
