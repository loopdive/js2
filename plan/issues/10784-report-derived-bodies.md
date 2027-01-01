---
id: 10784
title: "The performance report takes calls of the program's own functions for unproven"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: xs
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: none
goal: performance
layer-budget-allow-middle:
  count: 38
  reason: "2026-12-31: the report tells helpers of the compiler from the program's functions, and code that throws from slower ways, which nothing did before"
related: [9184, 9513, 10696, 10773]
origin: "Census of the thread on one analysis of values (#10773)."
---

# #10784 — What counts as proven

## Problem

The report says how many operations of a program have proven types (#9513). It counted too few:

1. Only the units of the inventory were functions of the program. A body that a pass gave a unit of its own (sealed bodies
   of classes, closures) or a version for guessed arguments was a helper with an unknown name, so a direct call of it
   counted as dynamic.
2. `if (link is null) throw …` before a direct read has a general conversion or a helper in the arm that throws, and the
   prototype of a class is looked up behind a test whether that has been done. Both counted as the slower way of the
   operation, although no value takes it.

## Implementation Plan

1. `programFunctions` in `src/ir/text/source-units.ts` is the one answer to which functions are the program's. The report
   and the list of slow places both use it; `SourceUnits.isSource` and the set in `program-performance-report.ts` go.
2. Compiler helpers such as `__member_get` also have the role `lifted-closure`. They have no place in the source, which
   tells them apart.
3. `type-proofs.ts` keeps the arms of a condition apart that end with a throw (`failingCode`, #10696) or fill a cache. They
   count only for operations that no other code does, such as those in `throw new Error(a.b)`. A function that always
   throws is ordinary code: it can run often.

## Acceptance criteria

- Tests for both (`tests/issue-9513-type-shares.test.ts`), and for a helper and for code in a `throw` statement, which stay dynamic.
- The emitted Wasm does not change: only the report reads this.
- Quality: one definition of the program's functions, no second walk for code that throws.

## Result

Shares of the operations that need a type, in % (proven / guessed / dynamic), Octane on WasmGC, 2026-12-31, main 8710e3ec78:

| Program | operations | before | after |
| --- | ---: | ---: | ---: |
| richards | 391 | 57 / 3 / 40 | 70 / 3 / 28 |
| deltablue | 682 | 48 / 2 / 50 | 68 / 2 / 29 |
| raytrace | 841 | 72 / 3 / 26 | 83 / 3 / 14 |
| earley-boyer | 2,970 | 9 / 11 / 81 | 75 / 11 / 15 |
| splay | 318 | 45 / 3 / 53 | 67 / 3 / 30 |
| navier-stokes | 548 | 66 / 3 / 31 | 70 / 20 / 10 |
| crypto | 1,973 | 52 / 15 / 33 | 68 / 15 / 17 |

- The programs are the same: only what the report says of them changed.
- A function of the program without any code that has a place, such as `() => {}`, still counts as a helper.
