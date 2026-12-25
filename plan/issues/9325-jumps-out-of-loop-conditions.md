---
id: 9325
title: "Nested loops with array elements in their conditions compile again"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: correctness
related: [9053, 9074]
---

# #9325 — Nested loops with array elements in their conditions compile again

```js
function f(a, n) { let i = 0, j = n; while (i <= j) { while (a[i] < 3) i++; while (a[j] > 3) j--; if (i <= j) { i++; j--; } } return i; }
```

On main `aa831868f` the IR path refuses this function, and others with nested loops that only read an array:
`br.label(7, break) targets no enclosing loop/block/switch label`.

## Cause

The copy of a loop on Numbers (#9074) stands in a `labeled.block`, and an element that is no Number leaves that block.
In `while (a[i] < 3)` the jump starts in the condition of a loop. The verifier walked the condition without the labels of
the blocks around the loop. That gap is older than #9074, but nothing before it put a jump in a condition. An optional
parameter with an empty set as its default hid the missing argument.

The IR itself is right: `emitLoopInstr` lowers a condition inside the frames of its loop, and `slotSsaOf` takes the
state at the jump. Only the check was wrong.

## Implementation Plan

- `walkLoop` in `src/ir/runtime/verify.ts` hands the labels of the blocks to the condition as well.
- Quality: the labels are a required parameter of `walkBuffer` now, so the type checker finds a call without them.
- Tests: nested `while`, `do` and `for` loops with `break` and `continue`, with and without labels, on
  arrays of Numbers and arrays where a later element is none, against the JS engine, on both backends.
