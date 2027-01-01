---
id: 10923
title: Read own function properties in the first table probe
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10353, 10590]
---

## Problem

The shared constructor reads the current prototype from a function.
The first literal probe skips the function's property table. This sent
20,729 reads per warm invocation of the archived TypeScript checker
at fa140b988e28 to the slow reader. The count measures calls only.

## Implementation Plan

Share table selection between firstTableRead and tableKeyRead in
wide-record-tables.ts. Use the existing exact key and live data checks.
Preserve the original receiver and getter on every miss. Compare slow
calls and module bytes on a dynamic constructor before and after the
change. Require Node agreement in both backends and force a bad hint
to show that the same reads still work through the slow path.

## Verification

On 2027-01-01 the focused dynamic-constructor test on 6a6870b7d066
and this change made 105 constructor calls and 112 wide reads in
each backend. Slow calls fell from 107 to 2. The original uninstrumented
module grew from 249,582 to 249,650 bytes in Linear and from 174,055
to 174,112 bytes in WasmGC. Perturbing the prototype hash in WasmGC
restored at least 100 slow calls with the same result. The test also
checks prototype replacement, primitive prototypes, getters, a proxy
and a constructor returning a different object against Node.

Both searches share a single receiver selection. Reading the bag once
also avoids repeating the lazy function-object check. A collision past
the second slot still needs the full search. The checker has not been
rebuilt or timed for this change.
