---
id: 8727
title: "Prepared IR path: each question for a native async callable builds up to twelve binding keys"
status: done
assignee: ttraenkler/native-async-callable-lookup
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 8657]
---

# #8727: each question for a native async callable builds up to twelve binding keys

## Problem

About 1,400 test262 files, nearly all of them TypedArray files, fail only because compiling one takes 11 to 21 s of CPU.
`irNativeAsyncCallableDeclaration` is one small part of that: many passes ask it for every call of the program, and for
each of its six declarations it built the binding key of both sides.

Measured on main a8997cdcec, 2026-12-23, Node 25.9.0, `built-ins/TypedArray/prototype/reverse/name.js`:

- 1,108,982 questions in one compile: 1,028,856 about an intrinsic, 80,077 about a unit, 49 about anything else
- 2.4 % of the CPU profile. An earlier profile of another state had shown 4 %.

## Implementation Plan

- `src/ir/runtime/native-async-callables.ts`: a map from symbol to declaration, built once from the frozen table
  `NATIVE_ASYNC_CALLABLE_DECLARATIONS`. The question reads the symbol of the reference, looks it up and compares the kind.
- The map cannot go stale: the table is a constant of the module. The callers do not change.
- Tried first and dropped: comparing kind and symbol against each of the six rows. It halves the cost of the question; the
  map makes it about ten times cheaper (1.1 million questions alone: 0.52 s, 0.26 s and 0.05 s).

**Quality criterion:** one table, one lookup, no change in a caller.

**Correctness criterion:** identical bytes. `tests/issue-3518-native-family-callable-declarations.test.ts` already pins
that each symbol is found under its own kind and refused under the other one.

## Result

User CPU of one compile of `built-ins/TypedArray/prototype/reverse/name.js`, one process per compile, median of four
alternating rounds, 2026-12-23, Node 25.9.0, self-checks as a production compile has them:

| State | before | after |
|---|---:|---:|
| main a8997cdcec | 17.21 s | 16.68 s |
| the same with PRs 8620, 8646 and 8571 merged | 11.24 s | 10.98 s |

With those three PRs fewer passes ask, so less is saved.

Identical before and after: five TypedArray files, six Promise files (five of them async tests) and every fifth of the
805 shared proving programs (161: 148 compile, 13 are refused or throw with the same message).
