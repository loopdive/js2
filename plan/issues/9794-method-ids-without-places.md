---
id: 9794
title: "A method's id no longer holds its place in the file"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
parent: 9375
related: [9375, 9376, 9783]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9794 — A method's id no longer holds its place in the file

A child of [9375](9375-rebuild-only-what-changed.md).

## Problem

A call that can reach a method on a prototype names it by an id, and the id was the file and the position of the method
in it (`m.mjs:152402`). An edit moves everything below it, so every function that calls a later method is another
function afterwards.

Measured 2026-12-26 on main `f4a1cc3f1` with #9783. Acorn has 1,478 functions before the final passes. So many are
exactly as in the build before the edit:

| Edit | Before | After |
| --- | --- | --- |
| Rename a local variable | 1,191 | 1,478 |
| Delete a statement | 1,191 | 1,477 |

Comparing them all takes 0.03 to 0.07 s. An edit that needs one more global or function still moves the numbers of
the others (501 and 63 stay); that is a later step of 9375.

## Implementation Plan

- `methodIds(fileName)` in `src/shared/contracts/method-candidates.ts`, beside the hint that holds the ids: the name a
  method is stored by, with a number from the second one on.
- `prototype-method-targets.ts` and `scope-scan-guards.ts` both made ids from positions, and use it.

Not covered: `sourceMethodIdentity` in `ascii-prefix-loop.ts` still uses the place. It names only the closures of a
proved text loop, and in Acorn it changes no function.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes.
- Code quality: both collectors use the one helper.

## Result

Both hold, 2026-12-26 against main `b9e4d8837`.
