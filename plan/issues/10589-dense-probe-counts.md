---
id: 10589
title: Count direct dense probes alongside get-index
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

On 2026-12-30 clean main a2237f4859 fails the dense array counter in
issue-7983 with 9 hits and 2 misses in get-index. Disabling probeElement
alone in an isolated control restores the old 11 hits and 3 misses.
Instrument dense-element with the existing first-block counter. Keep
the Node output comparison and the independent push, pop, tail and store
counts. Establish the exact split before updating the expected counts.

## Result

Two direct reads return from the first block and one falls through.
In three independent controls, replacing the first or second constant
read with a number removes one dense hit each. Replacing the third
removes one dense miss. The remaining get-index counts are 9 and 2.
Derive the instrumentation list from the expected counts so the names
cannot diverge. All 24 tests in issue-7983 pass with IR_VERIFY_ALLOC=1.
