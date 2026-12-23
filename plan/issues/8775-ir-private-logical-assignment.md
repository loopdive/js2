---
id: 8775
title: "Prepared IR path: logical assignment to a private name"
status: done
assignee: ttraenkler/claude-es2022-class-elements
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: xs
feasibility: easy
task_type: implementation
area: ir
language_feature: private-names
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8385, 8458, 8468]
---

# #8775 — `this.#x ||= 1`

## Problem

A class with `||=`, `&&=` or `??=` on a private name is refused at select. No reference on the dynamic carrier had a
lowering for these operators when private names came (#8385). It has one since #8468.

## Implementation Plan (2026-12-23)

`lowerReferenceForm` already hands every compound assignment of a private name to `lowerCarrierCompound`, which lowers a
logical one by `selectShortCircuit`. So the refusal in `prepared-class-refusals.ts` goes, with its helper, and nothing is
added.

Acceptance: the forms agree with Node (short circuit, one evaluation of the base, brand check by the read, accessors, a
write to a method or a getter alone throws only where it happens, `#f ||= function () {}` names nothing). No second
lowering.

## Result (2026-12-23, base da6e143438, before the change moved to 5219246668)

- The 21 test262 files with such an assignment (text search): 21 pass, 0 before.
- Guard sample of 554 test262 files: 360 pass before and after, none lost.
- The 805 rows of `scripts/prepared-byte-identity.mts` are identical.

Test: `tests/issue-8775-ir-private-logical-assignment.test.ts`.
