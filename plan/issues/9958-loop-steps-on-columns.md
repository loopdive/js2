---
id: 9958
title: "Moving work out of loops and reading flat strings change a function in its columns"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9908, 9926, 9927]
assignee: "ttraenkler/claude-loops-inlining"
---

# #9958 — Moving work out of loops and reading flat strings change a function in its columns

A child of [9375](9375-rebuild-only-what-changed.md), split from [9926](9926-slots-and-loops-on-columns.md) because
these two files waited for issue 9906.

## Problem

`readFlatStrings` answers new objects for 13 functions of Acorn, which the next pass reads into columns again: 10,400
instructions (measured 2026-12-27, base 1fd53519a). `hoistInvariants` changes nothing in Acorn, but walks every function
as objects (24 ms) and would cause a reading wherever it does change one.

## Implementation Plan

- **`read-flat-strings.ts`**: one loop over the rows finds the calls that stand in a loop, and only a function with one is
  changed. `reuseStringBounds` changes the test of a bound in place.
- **`hoist-invariants.ts`**: a function without a loop is left at once. What moves, and which instruction gives a value,
  are rows. What leaves a loop goes to the buffer around it while that one is written.
- **`packed/row-effects.ts`**: `RowEffects`, which the checks before output brought (issue 9921), tells the effects of a row.
  `forget` is new: something left the row.

Acceptance: the 805 programs of `scripts/prepared-byte-identity.mts` and Acorn on both backends give the same bytes, and
the tests of 9120, 9133 and 9906 stay as they are.

## Result

Both steps change a function in its columns. 805 programs and Acorn on both backends give the same bytes as
main, and 16,000 random functions with loops, labeled blocks, `try` and strings give the
same function as the old steps (2026-12-27). The review found that moving rewrote the whole nest and forgot every kept
effect in it: only labeled blocks are gone through now, as before. `conditionBuffer` replaces three copies of the step to
the condition of a loop.
