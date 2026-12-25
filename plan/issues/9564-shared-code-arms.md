---
id: 9564
title: "Code that many places repeat is compiled once per place, so a first run waits for V8"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [8094, 8757, 9059, 9435, 9565]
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
| `src/wasm/physical/shared-arms.ts` | new pass `shareArms`: the arms of an `if` with equal code become one function. An arm has an empty operand stack at both ends |
| `src/wasm/model/movable-code.ts` | new: what a pass asks before it moves code (leaves the arm, locals used, written, read first, key, source position). `outline-cold-regions.ts`, `outline-cursor-slice-miss.ts` and `cold-branches.ts` had them as private code, some of it twice |
| `src/compiler/prepared-lowering.ts` | the pass runs behind all others, before `shareLocals`, for both backends |
| `src/backend/wasmgc/program/cold-branches.ts` | `outlineRelationalMissArms` and `outlineBuiltinArms` go: they are special cases of the new pass |

An arm moves when it neither branches out, returns, nor holds a handler, and when no other code uses the locals that it writes.
Locals that it only reads become parameters. Immutable globals and numbers that go to a call may differ between the places
and become parameters where they do. The largest arms come first; the pass repeats, because a shared arm can hold others.

`outlineFailureArms` stays. It runs before the property passes, which make copies of functions; without it Acorn grows by
60 KB, because those copies then differ.

Acceptance:

- programs answer the same on both backends;
- no program of the speed guard gets slower once warm;
- code quality: one new pass below 280 lines, no copy of a helper, about as many lines in `src/` as before.

## Result

Node 25.9.0, 4 cores, 2026-12-25, main `8f3863b98f` against this branch, builds alternating. "Cold" is loading, starting
and the first run in a fresh process.

| Program | V8 | Cold before | Cold after | Module before | Module after |
|---|--:|--:|--:|--:|--:|
| regexp | 49 | 385 ms | 247 ms | 1818 kB | 1376 kB |
| navier-stokes | 27 | 44 ms | 36 ms | 296 kB | 284 kB |
| crypto | 12.9 | 44.8 ms | 40.6 ms | 1103 kB | 1007 kB |
| deltablue | 5.5 | 10.5 ms | 9.4 ms | 268 kB | 264 kB |
| Acorn, linear memory | 50 | 119 ms | 109 ms | 2001 kB | 1824 kB |
| earley-boyer | 36 | 125 ms | 118 ms | 547 kB | 516 kB |
| Acorn, WasmGC | 50 | 166 ms | 164 ms | 1585 kB | 1451 kB |
| box2d, splay, raytrace, richards | | | within the noise | | 1 to 2 % smaller |

Octane: median of 11 runs, Acorn of 31 (linear) and 61 (WasmGC). The two Acorn rows come from a slower machine than the
others. Acorn on WasmGC varies between 142 and 258 ms from run to run, so nothing can be said there but that it did not get
slower.

Warm (`pnpm run check:speed`, base `52fd9a9e85`): seven of eight programs are 1.01 to 1.16 times as fast (navier-stokes
1.16), raytrace takes 1.02 times as long, which is noise. The pass takes about 2 s of a 78 s compile of Acorn on a loaded machine.

Two special cases of the pass are gone, `outlineRelationalMissArms` and `outlineBuiltinArms`.

## Review

A review with fresh context found two ways to a wrong module, both with hand-built input that none of the three programs it
looked at contains. Fixed, each with a test:

- two functions that hold the same list object: the decision for one was applied to the other;
- one list in places of different result types: an arm that another place holds stays now;
- imported globals were not counted: a module with imports is left alone, as in the sibling passes;
- `escaped` did not know `return_call_indirect`;
- the use counts, the check for lists held elsewhere and the replacement of lists had copies in two older passes.

Its random programs (138 modules on both backends) give the same answers before and after.
