---
id: 10912
title: "A binary search computes in integers, with the arguments that all calls share"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [9569, 9659, 10748, 10790, 10909]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 200
  reason: "2027-01-01: two analyses that did not exist (same arguments of all calls, the middle of two numbers). The checks and copies of loops are those of #9659. Contains the 24 lines of #10909 below it."
layer-budget-allow-output:
  count: 8
  reason: "2027-01-01: the version for all that a guess does not fit keeps its mark in its name for LLVM, where a long name is cut and no name of a program can look like it"
---

# A binary search computes in integers, with the arguments that all calls share

## Problem

tsc keeps the members of a union sorted by id. `binarySearchKey` and `compareComparableValues` took 11 % of the time of a project with
very large types (sampled 2027-01-01). The same search in a small program took 253 ns on linear memory, 134 ns in Node 25.9:

- `low`, `high` and the middle are f64. Each turn converts the distance to an int32 and the middle to an index, and tests both.
- `offset ?? 0` is asked although no call passes an offset.
- The comparison is a function with a version for numbers. Clang puts the other version into the entry, which makes the entry too large
  to go into the loop.

## Implementation Plan

- `passes/same-arguments.ts`: a parameter that gets the same constant from every known call is that constant. A parameter handed on
  counts as what it gets itself, so recursion and chains of calls are no obstacle (least fixpoint over the calls).
- `inlined-bodies.ts`: a version whose last call was inlined has no body either. Its calls would otherwise count as calls.
- `analysis/midpoints.ts`: `low + ((high - low) >> n)` behind `low <= high` is between the two, as long as their distance is an int32.
- `check-loop-bounds.ts`: a loop with such a middle runs in two copies, by a check whether both ends are indexes (0 to 2 ** 30 - 1) in
  front of it. The check, the copies and the trial by the ranges are those of #9659. The bounds of a search are variables of the loop,
  so the checked copy starts with what the check made of them (`starts`).
- `llvm-definitions.ts`: the version for all that a guess does not fit stays a function of its own.
- Acceptance: answers as the JS engine for ends that are negative, fractions, `-0`, NaN, infinite, past int32 or missing, on both
  backends; the small program faster; no loop of #9659 changes.
