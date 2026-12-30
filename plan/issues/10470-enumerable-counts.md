---
id: 10470
title: Count truthy enumerable data in one guarded scan
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A function that only counts truthy properties with for-in builds a key
list and looks up every value by name. When all reads are inert and
only the count escapes, the ordering and the list are unnecessary.

## Implementation Plan

Recognize the complete reduction in IR before member legalization.
Keep its proof in enumerable-counts.ts and reuse the numeric increment
check in loop-slots.ts. Keep the existing loop on a miss. Share the
plain receiver and prototype admission code of plain-for-in-keys.ts
and its ordinary entry scan. Declare the new operation beside the
key-list contracts and use the realm's own ToBoolean.

No source spelling tests, second walk of the IR or separate table
lookup implementation. Require a zero initial value, an unobservable
index, the same receiver on presence and read, and just a unit
increment. Compare with Node on both targets including effectful
getters, prototypes, symbols, deletions and mismatched loop bodies.
Require positive evidence of generated code. Compare the native
runtime with main, V8 and Bun on matching and control programs.

For the local case, record a verified single-argument reduction on the
function only when the closed realm proof includes an unchanged
Object.prototype. Pass these unit identities into scalar-records after
inlining. Reuse its escape, descriptor, alias and write checks, including
the final value for duplicate definitions. Expand only small records
with NewValues in count-fields.ts. Require the literal to disappear
from generated code and an explicit prototype mutation to stay visible.

## Result

A verified count over a nonescaping literal of up to eight distinct
fields can use scalar replacement. Other matching reductions try one
checked scan. A miss runs the complete original loop. Legacy accessor
lookups now reserve the root accessor even for computed names and
exclude the static proof.

All 251 targeted tests passed across seven files with IR_VERIFY_ALLOC.
The 24 new cases include both backends, forced misses, indirect root
changes, mutations in getters, proxies and generated code checks.

Against c932fb530c, median native milliseconds for one million calls
went from 79.038 to 0.673 with one changing field and from 124.305
to 0.366 with three. Both won 36/36 pairs each against Bun 1.5.0
build --compile and Node 24.24.0. After deleting and replacing one
key before the loop the time went from 82.817 to 20.239 ms, ahead
of Node at 85.396 and behind Bun at 10.899. No startup or build
time is included.
