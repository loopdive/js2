---
id: 11044
title: Share repeated reads of a permanent own property in a loop
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [10359, 10455]
assignee: ttraenkler/codex-astra-fixed-fields
---

## Implementation Plan

Use the existing fixed data probe in fixed-member-pairs.ts for reads of one
literal name on one SSA value in the same straight-line part of a loop.
Keep the existing indexed pair selection and its priority. Reuse readProbe
for null checks and delayed answers. Never merge receiver slots or infer
identity from source names. Leave reads owned by direct method lowering
to that pass. Keep the existing threshold of two sites that can define
fixed properties. On a probe miss, perform each original Get where it stood.

## Requirements

Exercise own data, writes, call receivers, proxy traps, inherited getters,
receiver changes and forced misses. Check that the ordinary and linear
backends use a shared guard and return the same results. Compare a workload
with repeated field reads before and after the change, keeping the input
and the three output targets together. Require one general proof for
permanent data and no new runtime helper.

## Result

Three or more reads can share one nullable result within the current
iteration. Both the indexed pair and the repeated field use the same
null check and fallback builder. Each independent guard can be disabled
on its own. A miss executes the original accesses in order. Only the
reference to a field value is stable, and the object it names can change.

144 checks passed in eight test files, including configurable and writable
fields, a shadowed iterator, two interleaved field names and forced misses.
A discarded sum had allowed the iterator test to lose its read. The new
fixture exercises an own iterator and consumes the sum on both revisions.

On a validation workload with 400 records and 200 repetitions, the median
paired warm time fell by 0.76% for native code, 0.86% for linear memory
and 1.83% for garbage-collected WebAssembly in 16 rounds. The parser
control produced identical files for all three targets. These are local
measurements on two programs, with a separate compilation in progress.
