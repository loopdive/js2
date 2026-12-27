---
id: 10173
title: "Rare arms, shared throws and Number regions on Wasm code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10138]
related: [8069, 8094, 8099, 9558, 9963, 10007, 10138]
assignee: "ttraenkler/claude-output-columns"
---

# #10173 — Rare arms, shared throws and Number regions on code in columns

Another part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

Five steps in the middle of the fused reads take instruction objects: `outlineFailureArms`, `outlineTypeErrorThrows`,
`keepSmallIntegers`, `specializeNumberRegions` and `outlineRelationalMissArms`. `outlineBuiltinArms` runs later and is
built like the last of them. The steps before and behind stay on objects for now, and the ones behind find code by the
identity of its objects: `sourceCalls` of `builtin-singleton-reads.ts`, `guards` of `chained-field-tests.ts`, `guards`
and `stores` of the receiver layouts, and `comparisons` of the module fields. Measured on 2026-12-27 on ae9d49112:
packing and unpacking alone in this place changes the bytes of Acorn.

## Implementation Plan

- `PackedCode` can keep the objects that it was packed from, and gives them back for code that no step changed.
  `inColumns` runs steps between others that hold objects. Both go once the steps behind read columns.
- `src/wasm/physical/packed-lists.ts` has what steps share that give a changed list a new number: `listRewriter` (the
  counterpart of `projectionRewriter`), `withNested`, `listOf`, `calleeIn` and `localsWrittenIn`, which moves there from
  `reference-analysis.ts`.
- An arm that becomes a function is found and checked in columns and turned into objects only for its helper.
- `numericProjection` answers for a row and the end of its list.
- The throws leave `cold-branches.ts` for `type-error-throws.ts`. The two ways to group arms become one.
- The key that a store writes is a field of the store (`storedKey`) and no longer in a table for the whole process.
- Acceptance: same bytes for Acorn and the 805 programs of `scripts/prepared-byte-identity.mts`, build not slower.
  Quality: no search index and no instruction object in a predicate of the steps, no second copy of a rewriter.

## Result (2026-12-27)

Same bytes for Acorn and for all 805 programs, those with `JS2WASM_VALIDATE_PREPARED=1`. Acorn takes 34.1 s
instead of 34.7 s, the mean of four alternating builds each, which scatter by 4 s: no difference that can be measured.

`outlineFailureArms` was tested with 12,000 nested blocks and now is with 1,300. Code that deep did not get to it: a
switch with 1,400 cases runs out of stack in the driver of the IR. Packing and unpacking take fewer frames per level
than before.

An independent review compared the old and the new steps on 900 random modules. Two differences stay, both valid code:

- A list that stands twice in one parent is rewritten where it stands last, so two helpers can swap their numbers.
- One instruction object that stands at two places counts as two places.
