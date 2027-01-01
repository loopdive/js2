---
id: 10878
title: Stop function property lookup at the first matching descriptor
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [8003, 8350, 9158, 10845]
assignee: ttraenkler/codex-astra-lookup-storage
---

## Implementation Plan

Keep the storage object across the ordinary property probe. Consult the parent only after an own miss. Preserve incomplete object checks and virtual string properties. Verify accessor replacement, inherited reads, and measured effects on full application workloads.

## Verification

A function's own entry now returns from the same probe as the other carriers. The lookup loop no longer fetches a function's parent on a hit. It still checks the receiver before the first probe and reads live links on misses. The two runtime files shrink by eleven lines.

On 563c37da64 four older rows expected an abort for operations that now return. Both affected files failed the same four rows without this change. Check the names installed on RegExp.prototype as a set, a dynamically named Object static, and the integrity of a non-extensible array prototype. Retain the named failure for unmodelled keys on Date.prototype. A new case checks that a getter returning undefined shadows the inherited method until deletion, then exposes the inherited method on the next read. All 40 tests in the six focused files passed. All 18 selected Test262 cases for Symbol.hasInstance and prototype getters passed in isolation.

For each of three complete package programs, each compiler revision emitted all three targets together. A rotating comparison used 16 fresh processes per variant. Both invocations in each process had to agree with the reference. Warm medians in milliseconds on the validation workload were 620 to 602 native, 759.5 to 716 linear and 1272.5 to 1181.5 GC. Those were faster in 14, 16 and 16 of 16 pairs. On the rendering and data transformation controls the median paired change was within 1.1 percent in either direction. No speed claim for the controls.
