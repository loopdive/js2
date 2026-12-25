---
id: 9335
title: "Prepared path: locals no instruction uses stay in the module, and V8 needs gigabytes for a function with thousands"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: backend
goal: ir-full-coverage
sprint: current
related: [1058, 8757, 9024, 9296]
assignee: "ttraenkler/typescript-compile"
---
# #9335 — locals without a use

## Problem

`shareLocals` (#8757) gives the locals of a function shared slots. A local that no instruction accesses is not in its
list of lifetimes, so it was taken for one that can't share, and kept a slot of its own. Earlier passes leave thousands
of them: the function that makes TypeScript's `SyntaxKind` enum has 4,840 locals after the pass, fewer than 70 of them in use.

V8's baseline compiler tracks every local at every branch. For TypeScript 5.9.3's scanner (6,251 lines) starting the
module took 1,490 MB and one second. The compiler does this itself, because it runs a program's setup at compile time
(#9024): the build of the whole TypeScript compiler was killed there, on a machine with 16 GB.

## Implementation Plan

In `src/wasm/physical/shared-locals.ts` the walk also returns the locals it saw but can't share. Only those get a slot
of their own; a local in neither group gets none. The early return for fewer than two lifetimes goes, because such a
function can have unused locals too.

Acceptance: unused locals are gone, answers stay the same (two rows in `tests/issue-8757-locals-share-slots.test.ts`).

## Result

TypeScript's scanner, only the functions its inputs call, 2026-12-25:

| | Before | After |
| --- | --- | --- |
| Most locals in one function | 4,840 | 70 |
| Memory for starting the module | 1,486 MB | 66 MB |
| Time for it | 1.0 s | 0.1 s |
| Peak memory of the build | 4.3 GB | 3.0 GB |
