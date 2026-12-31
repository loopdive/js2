---
id: 10016
title: "IR: a loop that fills or copies a number buffer becomes one instruction"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 9110, 9450, 9566, 9978]
assignee: "ttraenkler/faster-equivalents"
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
func-budget-allow:
  - src/ir/lower-generic.ts::lowerIrFunctionBody
origin: "Project lead, 2026-12-27: transform code into something that does the same more efficiently"
---

# #10016 — Fill and copy loops as one instruction

## Problem

`for (let i = from; i < to; i++) a[i] = v;` stores element by element, also where `a` is plain memory of numbers
(#8886). Wasm has `array.fill`, `array.copy`, `memory.fill` and `memory.copy` for that, which an engine runs with the
widest stores of the machine. Neither V8 nor Binaryen makes one of them out of a loop. Since #9978, `a.fill(v, from, to)`
and `a.set(b)` are such loops too.

## Implementation Plan

| Step | Where |
|---|---|
| Two operations on number buffers, `buffer.fill` and `buffer.copy`, whose elements all lie in the buffer | next to `buffer.matches` (#9110) in the core, the effects, the verifier and the lowering, to `sequence.fill` and `sequence.copy` |
| Recognize the loops: a counter that goes up by one, one store, a value that is the same in all passes or an element of the same storage | new `src/ir/analysis/bulk-loops.ts`, on `loopRangeOf` and `LoopConstants` (#9566) |
| Put the operation in front of the loop, behind one test: enough elements, all in their buffers, no element read that was stored before. The loop stays for the rest | new `src/ir/passes/bulk-loops.ts`, at the start of the stage `unrolled` |
| `__fill_*` of linear memory stores one by one: use `memory.fill` for bytes and zeros, and copy what is filled for the rest | `src/backend/linear/heap.ts` |

The pass comes behind the ranges and `divideLoops`, which ask what a program stores, and in front of `unrollAndJam`. It
is a file of its own, as agreed with the threads of #9566 and of the shared buffer. It is off for `prefer: "compact"`.

Reused: `loopRangeOf`, `onlyCounts`, `LoopConstants`, `rewriteBlocks`, `NewValues`. Removed: the private copy of "what
the condition computes, computed again" in `search-in-runs.ts` becomes `passes/recomputed-values.ts`, for both passes.
`copy-loops.ts` (#9450) answers the same question about objects whose kind only the running program knows, on
`dyn.member_get` and `dyn.member_set`; it shares no instruction with this one.

### Acceptance criteria

- Each kind of loop answers what Node answers on WasmGC and linear memory, for empty, short, long, overlapping, negative
  and overflowing ranges.
- A short loop is about 1 ns slower, a long one several times faster.
- Quality: one analysis without code generation, one pass without analysis, no predicate that exists already.

## Result

Nanoseconds for one loop, WasmGC and linear memory in V8 (Node 25.9), before → now, best of 14 runs, 2026-12-27:

| Loop | 4 elements | 128 elements | 1,024 elements |
|---|---|---|---|
| fill `Int32Array`, WasmGC | 2.8 → 3.8 | 56 → 42 | 452 → 76 |
| copy `Uint8Array`, WasmGC | 3.7 → 4.2 | 73 → 9 | 589 → 17 |
| copy `Float64Array`, WasmGC | 4.2 → 5.2 | 74 → 23 | 613 → 80 |
| fill `Int32Array`, linear | 2.1 → 2.8 | 43 → 27 | 384 → 66 |
| zeros in a `Float64Array`, linear | 1.9 → 2.4 | 42 → 14 | 364 → 55 |
| copy `Uint8Array`, linear | 2.5 → 3.0 | 59 → 8 | 489 → 16 |

`new Array(n)` on linear memory uses the same `__fill_*`: as before up to 64 elements, 418 → 148 for 1,000.

Of 198 larger programs, compiled for both backends, 107 of the 396 modules changed. All answer like Node. They take
0.955 of the time (geometric mean) and 48 bytes more. The best is `http-range-coalesce` (9.1 → 3.1 ms), the worst
`archive-tape-restore-coalescing` on linear memory (5.9 → 6.2 ms), whose loops are short.

From how many elements on one instruction is used comes from this measurement (`BULK_ELEMENTS`).

## Left out

- Typed arrays that a function makes for itself (`vec.*`), and a counter that has no proof to be an int32.
- The value of the assignment used (`a[i] = a[j] = b[i]`), and a variable that switches between two typed arrays: both
  make the arrays general objects of the realm. A plain `a[i] = b[i]` does not, with or without `| 0` (measured
  2026-12-27 in 18 spellings).

## Size budgets

2026-12-27: two operations of the IR need their two interfaces in `core/nodes.ts` and one `case` each in the three
switches over all operations. What they do stands in the smaller modules those switches call.
