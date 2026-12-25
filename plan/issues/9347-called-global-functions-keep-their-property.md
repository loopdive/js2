---
id: 9347
title: "A script that calls parseInt can also read it as a value, whatever keys it writes"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
parent: 9038
related: [8213, 9275, 9319]
---

# #9347: A called global function keeps its property

## Problem

A direct call of `parseInt` keeps the built-in's own plan. Where code may write the global object by a key nobody
knows, the realm left the property out (#8213), so that no replaced function goes unseen. Then each value read of the
name aborted, also in a program that never replaces it. Node's library reads `parseInt` as a value
(`primordials.NumberParseInt`) and writes computed keys, so each program with it that calls `parseInt` ended there.

## Implementation Plan

- `realm/global-function-values.ts` tells the two reasons apart: a name that a script declares stays without its
  property (`unseeded`), a name that a script calls keeps it (`pinned`).
- A pinned name joins the built-ins that no write may replace (#8551, `heldGlobalNames`): the write or delete aborts by
  name, not the read. No new check at run time.

Acceptance: the property reads as in Node; each program of `tests/issue-8213-*` that replaces, deletes or declares a
called function still aborts; no program outside these changes its bytes.

## Result

`tests/issue-8213-global-function-values.test.ts` has the new case, which stops with a trap on main.
Three more programs replace or delete a called name by a computed key while the property is there, and abort.

- 805 + 57 programs of the byte-identity lists compile to the same bytes as main 1778ad72df.
- `heldGlobalNames` is unchanged: the names a call pins are simply none of the replaceable ones (`GlobalObjectKeys.live`).
