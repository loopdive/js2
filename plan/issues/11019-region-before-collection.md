---
id: 11019
title: Return an open region before collecting the loop
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: backend
goal: performance
related: [8531, 9183, 9466, 10677]
assignee: ttraenkler/codex-astra-loop-collection
---

## Implementation Plan

A loop may reach the collection limit with an open region full of
temporary objects. Try returning that region first. Decide whether
collection is still due from the resulting heap size, and update the
delay only once. Keep the existing root checks and allocation policy.

Cover both outcomes at the boundary, including the delay after retained
objects force a collection. Check the generated targets on repeated
workloads and compare memory use and elapsed time.

## Requirements

At a loop boundary return temporary storage only when no live reference
can reach it. Decide on collection once, using the remaining heap. Keep
the previous collection delay rules for retained data. Exercise different
control flows and compare both the work per call and the memory needed.
Only the linear memory backend changes.

## Verification

The tests use a conditional, its inverse and an early exit. Each keeps
zero boxes, one older box or a chain that reaches into the region.
Another test checks the delay after an unsuccessful return. The ten
memory test files pass all 305 cases. Type checking and lint pass.

Compared with 6fe3b0ba91, a repeated allocation workload runs fewer
collections in its first and second calls (30 to 5 and 29 to 2).
The largest linear memory stays at 78.3125 MiB. In separate uninstrumented
runs the second call is faster in 17 of 18 native pairs and all 18
linear pairs. The median paired changes are -5.97% and -6.26%.
Median peak process memory moves from 50.09 to 50.13 MiB for native
and 188.83 to 188.66 MiB for linear.

The self-parse comparison on the same base has 24 pairs. Native goes
from 157.5 to 154.5 ms for the second call. Linear stays at 195.5 ms.
The first call with startup moves from 278 to 280 ms on linear with a
zero median paired difference. In 28 more pairs on e7d9deb29f both
linear builds take 298 ms with startup. The earlier, larger version of
the loop helper had a repeatable cost on the first call.

Each build emits all three targets from the same IR. Both calls in each
process return the expected result. The GC modules are byte-identical.
The shared release check keeps collection outside the helper so the
caller can update its live references.
