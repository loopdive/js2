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

## Verification

The boundary tests retain a chain of three objects, let a temporary
region go and check the delay after an unsuccessful return. The ten
memory test files pass all 298 cases. Type checking and lint pass.

Compared with f66db30f0b, a repeated allocation workload runs fewer
collections in its second call (29 to 2). The largest linear memory
stays at 78.3125 MiB. In separate uninstrumented runs the second call
is faster in 13 of 14 native pairs and 12 of 14 linear pairs. The
median paired changes are -6.28% and -5.83%. Median peak process memory
moves from 50.17 to 50.19 MiB for native and 225.89 to 226.61 MiB for
linear.

Five programs built all three targets from the same IR on each side.
Both answers match for every process, the five GC modules are identical
and the ten other files are smaller. The initial self-parse comparison
is inconclusive (162 to 163.5 ms native and 201.5 ms on both linear
builds). The other three native medians are lower by 1.6 to 2.5%.
The final source cleanup leaves all three self-parse files identical.
