---
id: 9903
title: "Linear memory: a large program compiles within 1 GB, and texts and byte arrays are as long as on WasmGC"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: linear-backend
language_feature: strings, typed-arrays
es_edition: multi
goal: ir-full-coverage
related: [8381, 9172, 9379, 9668]
assignee: "ttraenkler/number-loops"
origin: "Two staging tests of test262 that pass on WasmGC and fail on linear memory, found by the full run with both backends."
---

# #9903 — two staging tests that fail only on linear memory

## Problem

1. `staging/sm/expressions/object-literal-__proto__.js` ends the compiler with "heap out of memory" under the 1 GB limit
   of the test runner. The program has 1,884 texts for `Function`, which makes 11,579 functions. While linear memory code
   is made of it, 457 MB come on top of 733 MB. 418 MB of them are the answers of `LoopFields`: for each of 2,673 fields
   a `Set` of the functions that may write it, 20.5 million entries in all (#9379).
2. `staging/sm/String/replace-math.js` stops with "unreachable" instead of a RangeError. A text of linear memory may be
   as long as on WasmGC (`NATIVE_STRING_MAX_LENGTH`, 2 ** 29 - 24), but an array there held at most 2 ** 28 - 1 elements,
   whatever their size. The builder of the text reached that limit first. `new Uint8Array(300000000)` stopped as well.

## Implementation Plan

| Change | Where |
| --- | --- |
| `CallGraph.reaching` answers a `FunctionSet`, which has a bit for each function | `src/backend/linear/call-graph.ts`; its users only change the type they name |
| The limit of a sequence is one of bytes, as `__alloc` needs it. Elements of eight bytes keep theirs | `Heap.zeroed` in `src/backend/linear/heap.ts` |

### Acceptance criteria

- Both tests pass on linear memory under a heap limit of 1 GB.
- WasmGC code stays the same, since only files of the linear backend change.
- Making linear memory code takes no longer than before.
- Code quality: one kind of set for all questions to the call graph.

## Result

- `object-literal-__proto__.js` compiles under `--max-old-space-size=1024`, where main needs more than 1,200. The step
  that makes linear memory code holds 773 MB instead of 1,190.
- `replace-math.js` passes in 1.4 s. Byte arrays, 16-bit arrays and texts of 270 to 540 million elements work, and an
  array above 2 ** 30 elements is a RangeError, as before.
- Making linear memory code of a program with 2,298 functions takes 422 ms instead of 483 (medians of 7, both trees at
  the same time).

## Not covered

`let s = "ab"; while (true) s += s;` never throws "Invalid string length", as on main: it traps on WasmGC and never ends
on linear memory. A text longer than the limit is refused where it is built in one go, but not where two texts are joined.
