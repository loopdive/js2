---
id: 8564
title: "Prepared: a refusal inside a class member costs the member, not the file"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7354, 8521]
---

# #8564 — Abort bodies for class members and top-level closures

## Problem

A function whose body the Prepared path cannot lower becomes a run-time abort, so a program that never calls it runs. A class member, a
constructor, and an arrow or an object method in top-level code do not: the refusal loses the whole file.

```js
class U { m(a) { return (a **= 2); } }
print("ok"); // refused at compile time; with a function declaration in place of the class it prints ok
```

`ordinaryOwner` (`src/ir/control-flow/abort-bodies.ts`) gives a refusal only to function expressions and to function declarations of the script. A class
member is a unit of its own, and its lowering asks `abortedBody` already.

## Measured

List of 2026-12-21 (24,153 rows that do not pass, 17,498 of them compile errors), counted by the function the refusal names:

| Files | Where the refusal is |
|---|---|
| 9 | a class member: 8 an array spread in a static generator, 1 an optional chain in a constructor |
| 598 | a closure of top-level code; 412 of them name an identifier that is not in scope, mostly `Temporal` |

These files call the member they stop in, so an abort body moves next to none of them to a pass. The large groups about classes ("has a field", "has an
async method") refuse the class, not a body. The gain is for ordinary programs.

## Implementation Plan

1. `ordinaryOwner` also answers for a class member lowered as its own unit, and `OrdinaryFunction` names those kinds.
2. A closure of top-level code (arrow, object method) is lowered with its enclosing unit; it needs the check `cx.resolver.abortedBody` that a function
   expression has. Take it only where the same line serves both.

**Code quality.** One rule in `ordinaryOwner`; no second place that decides who owns a refusal.

## Acceptance criteria

- Each form above, uncalled, runs and agrees with node; called, it ends at the run-time abort whose row names the member.
- The control files keep their bytes.
