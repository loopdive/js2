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
  count: 9
  reason: "2027-01-01: the version for all that a guess does not fit keeps its mark in its name for LLVM, where a long name is cut and no name of a program can look like it; what finds names in LLVM text is one pattern for all now"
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
- `analysis/ordered-distance.ts`: behind a test of their order, the distance of two numbers is not negative, and the lower one with a
  part of it (a shift, or a rounded quotient by 1 or more) is between the two. No spelling of a middle is asked for: for
  `(low + high) >> 1` the ranges alone are enough.
- `check-loop-bounds.ts`: a loop that runs while one of its variables is below another one runs in two copies, by a check whether both
  are indexes (0 to 2 ** 30 - 1) in front of it. The check, the copies and the trial by the ranges are those of #9659. The checked copy
  starts with what the check made of them (`starts`).
- `llvm-definitions.ts`: the version for all that a guess does not fit stays a function of its own.
- Acceptance: answers as the JS engine for ends that are negative, fractions, `-0`, NaN, infinite, past int32 or missing, on both
  backends; the small program faster; no loop of #9659 changes.

## Result

The search in a small native program: 253 ns before, about 145 ns after, 134 ns in Node 25.9 (2027-01-01).

The rule first asked for the spelling `low + ((high - low) >> n)`. A review against "abstract rules over special cases" (2027-01-01)
replaced that. Best of 12 runs on V8, linear memory / WasmGC, ns per search of 1,000 numbers:

| middle | asked for the spelling | asks for the order |
|---|---|---|
| `low + ((high - low) >> 1)` | 110 / 107 | 111 / 107 |
| `low + ((high - low) >>> 1)` | 162 / 161 | 101 / 110 |
| `low + Math.floor((high - low) / 2)` | 147 / 148 | 103 / 109 |
| `(low + high) >> 1` | 102 / 102 | 74 / 74 |
| `(low + high) >>> 1` | 104 / 104 | 71 / 75 |
| `Math.floor((low + high) / 2)` | 124 / 133 | 82 / 83 |
| no search: two ends that swap their elements, per step | 13.1 / 11.7 | 9.0 / 7.3 |

Measured together with #10920 and the main of 2027-01-01 (the version before had #10909, not these):

| tsc 5.9.3 as a trained native program (2027-01-01, in turns on one box; Node 25.9) | before | after | Node |
|---|---|---|---|
| native program | 175.0 MB | 173.0 MB | |
| 675 files, median of 3 | 1.54 s, 666 MB | 1.24 s, 637 MB | 1.99 s (one run) |
| project with very large types, 2 runs | 15.89 / 15.53 s, 2,423 MB | 14.17 / 14.16 s, 2,183 MB | 13.78 s (one run, beside a compile) |

Output and status are the same as Node's on the 2 files and the 675 files. In samples of the last project the search and the comparison
fell from 11.1 % to 7.7 % of the time.
