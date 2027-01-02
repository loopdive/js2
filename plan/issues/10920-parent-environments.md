---
id: 10920
title: "A closure refers to the environment of the function that makes it"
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
related: [10433, 10570, 10909]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 172
  reason: "2027-01-01: a pass that did not exist, on the questions of ClosureUses. Nothing in the layer did the same by other means."
---

# A closure refers to the environment of the function that makes it

## Problem

An environment holds a copy of every value that the closure needs. A function that makes many closures therefore copies what it has
captured itself into each of them. In tsc 5.9.3 `checkTypeRelatedTo` makes 30 closures with 429 captures in all, 2.3 KB, for each of
its 98,643 calls on a project with very large types (log of a compile and a count in Node, 2027-01-01). Most of these values are
variables of `createTypeChecker`, which `checkTypeRelatedTo` has in its own environment.

## Implementation Plan

- An environment never changes, and the closure that a function runs on is its first parameter. `passes/parent-environments.ts` lets
  a closure capture that one pointer instead of two or more values from it. Its body reads them in two steps, over several levels if
  need be.
- `closure.cap` can read from another environment than the own one. It then names the layout.
- It runs last, as the second half of `settleEnvironments`: versions of functions take the environment of their original as it is, so no
  layout may change before all versions are made. Which closures may get another layout is the question of `ClosureUses` (#10433).
- On linear memory a body does not ask whether its own environment is one (`object.as` with `proven`).
- A closure then keeps alive all that its maker captured, also what only the maker needs, as the contexts of V8 do. A program can
  hold more memory by that: a chain `cur = node(cur)` whose links no inner function reads stays alive (found by the review).
- The fields of a new environment are collected in `environment-fields.ts`, for this pass and for #10433.
- Acceptance: answers as the JS engine over several levels, for closures in loops, generators, functions that are objects and versions,
  on both backends; the function that makes the closures no longer reads what it only hands on; tsc faster.

## Result

In tsc 587 closures refer to their maker's environment, and the captures that they copy fell from 4,475 to 2,032 (log of the compile,
2027-01-01). Making and calling closures in a small native program: 43.6 ns before, 41.8 ns after, 72 ns in Node 25.9.

Measured together with #10912 and the main of 2027-01-01 (the version before had #10909, not these):

| tsc 5.9.3 as a trained native program (2027-01-01, in turns on one box; Node 25.9) | before | after | Node |
|---|---|---|---|
| native program | 175.0 MB | 173.0 MB | |
| 675 files, median of 3 | 1.54 s, 666 MB | 1.24 s, 637 MB | 1.99 s (one run) |
| project with very large types, 2 runs | 15.89 / 15.53 s, 2,423 MB | 14.17 / 14.16 s, 2,183 MB | 13.78 s (one run, beside a compile) |

Output and status are the same as Node's on the 2 files and the 675 files.
