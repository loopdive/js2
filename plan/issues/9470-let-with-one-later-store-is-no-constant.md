---
id: 9470
title: "A top-level `let` with one later store was read as its initializer"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
complexity: S
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9099, 9151, 9425]
assignee: "ttraenkler/claude-octane"
---

# A `let` with one later store is no constant

## Problem

`let h = 10; h = 12; function P(v) { this.v = v; } P.prototype.read = function () { return h; }; new P(1).read()` gave 10. The reviewer of
issue 9425 found it: with structs for classes, a counter such as `let next = 1; class P { constructor() { this.id = next; next++; } }`
would give each instance the same number.

A number that the only store of a name gives is a constant of the program (#9099). `onlyValue` took the initializer for that store as soon
as the name had exactly one. `identifierWritesOf` counts the initializer of a `var`, but not that of a `let` or `const`, so for
`let h = 10; h = 12;` the one store is the second.

## Implementation Plan

- `names.ts`: `onlyTarget` gives what the only store stores in; it replaces `isWrittenOnce`. `known-types.ts` asks that this is the
  declaration itself. `for (k in …)` in `statements.ts` asks the same helper.
- Counting the initializer of a `let` as a store is wrong: a read in its temporal dead zone would then give the number instead of a
  ReferenceError.
- A `let` or `const` that is never stored in again was not folded before and is not now.

Acceptance: the rows with 9470 in `tests/issue-9099-sealed-values.test.ts` agree with node, and Octane's modules keep their bytes.
