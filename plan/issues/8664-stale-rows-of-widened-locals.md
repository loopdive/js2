---
id: 8664
title: "Root tests: a widened local lives in an `anyref` slot"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: test
area: tests
goal: ir-full-coverage
sprint: current
related: [7687, 7692, 7769, 8523, 8544]
---

# Two rows that expect the old type of a slot

## Problem

Two of the 19 cases of `tests/issue-7687-local-storage-join.test.ts` fail on main 692079df2a:

- "a copy cycle of typed values keeps its locals unboxed; one dynamic source widens the cycle"
- "widens a local stored a member of this, a call through this, or a member of such a local"

They read the type of a local's slot in the text of the module and expect `externref`. The slots are `anyref`.

## Cause

PR 7978 (#7769, "standalone internal GC carriers", merged 2026-12-08, bc6c8528ac): standalone keeps a dynamic value as
`anyref`, no longer as `externref`. Measured by compiling the row's program at both commits: `a` and `b` are `externref` in
the parent bc6c8528ac^1 and `anyref` in bc6c8528ac and on main 8543235393. The rows are from 2026-12-03.

What the rows check is that a dynamic store widens the local and that a typed cycle stays `f64`. Both hold.

## Implementation Plan

- `tests/issue-7687-local-storage-join.test.ts`: the two rows expect `anyref`. No source file changes.
- Acceptance: all cases of the file pass; the typed rows (`f64`, `i32`) stay as they are.

## Not here

`tests/issue-7692-computed-key-absent.test.ts`, "a read past a left-out member to a property the chain holds further on",
fails on main too. The answer is right: `typeof read([], "map")` is `function` on main 8543235393 as in Node 22.23.5, also
where `map` is then called. PR 8212 (#8100, `Array.prototype`
`some`, `find`, `map` and others, 83a1068bbd, 2026-12-17) made it so: a bisect from 743f0d270e to main finds the first
right answer there. PR 8580 (#8523) already changes the row: it compares with Node, and the abort stays pinned
with a key built at run time.

## Tests

`tests/issue-7687-local-storage-join.test.ts`
