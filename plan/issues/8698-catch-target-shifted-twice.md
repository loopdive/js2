---
id: 8698
title: "buildStandardTryTable moves the catch targets of an inner try_table twice"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-linear-neutral
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: exceptions
goal: correctness
sprint: current
related: [5139, 2997]
# #8432 (names the unread parameter) is not on main yet
---

# #8698 — the target of an inner `try_table` is moved twice

## Problem

`buildStandardTryTable` (`src/wasm/physical/exception-control.ts`) builds blocks around a region that is already written, so
every branch out of the region must go further by the number of new labels. `bumpBranches` does that. For a `try_table` inside
the region whose catch leaves the region it adds the number twice. The module is then invalid (`invalid branch depth`), or,
with enough labels around it, the exception continues at a wrong place.

No program is known that reaches it on main 4d55a254a3: none of the 805 programs of
`scripts/prepared-byte-identity.mts` changes a byte when the second move is removed. The scaffold's own catches always stay
inside the scaffold. A hand-written region that leaves by a catch would be hit, and nothing would say why.

## Cause

The same fix was made twice for #5139 (8270bbbaef on 2026-08-28 and 36174672e4 on 2026-08-29), once as an arm of the chain and
once after it. The merge kept both.

## Implementation Plan

- Remove the second copy, which needs two casts. The arm in the chain stays: it stands beside `br` and `br_table` and is typed.
- Tests with modules written by hand and run in the engine, for a catch in the protected region and one in a handler: they
  land behind the scaffold.

### Acceptance

- Both tests fail on main and pass with the fix. No program of `scripts/prepared-byte-identity.mts` changes.
- Quality: one place that moves the target.

## Result

Measured 2026-12-23 on this branch against main 4d55a254a3.

- `tests/issue-8698-catch-target-shift.test.ts`: on main both modules are refused by the engine (`invalid branch depth: 6`
  and `catch kind generates 0 operands, target block expects 1`); with the fix both answer 1.
- With the remaining arm removed both tests fail too.
- `scripts/prepared-byte-identity.mts`, 805 programs: this change alters none.

Not touched: the parameter `catchAll` of `buildTargetTaggedTry` in the same file is never read. That is the subject of #8432.
