---
id: 10457
title: Share a for-in presence check with its first property read
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The ordinary for-in loop checks whether a listed key is still present.
The first expression of the body often reads the same property.

## Implementation Plan

Use the existing own data property probe to answer both questions where
the key and receiver are unchanged. Keep both original operations on
misses. Only allow the local binding and immediate reload of the key
between the operations. Share the loop matching and read probe expansion
with #10455 in src/ir/program. Keep loop matching out of the general
dispatcher and add no runtime helpers. Test the actual guard in both IR
layouts, missed probes, inherited properties, getters, proxies, deletion
and mutation between iterations. Compare native results with and without
the change and check emitted size and a control outside enumeration.

The array-only control slowed down in both orders. Use function-local
object literals as a signal for repeatedly created ordinary objects.
Ignore top-level initializer tables for this decision. Share its fact emission with the fixed descriptor
heuristic. Use it for profitability alone and require unchanged code
on the two controls without function-local object literals.

## Verification

IR_VERIFY_ALLOC=1 passed all 96 tests for #10457, #10455, #9116 and
#9332, including both key representations, returned values, deletion,
proxy traps and effects. The normal IR has one guard for both uses
and the forced-miss IR has none. A separate integration with #10219,
#10246 and #10247 passed 84 tests. TS7, Biome, file and function
budgets and the compiler boundary inventory passed. The repository
migration remains incomplete.
