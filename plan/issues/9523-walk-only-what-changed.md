---
id: 9523
title: "The type analysis walks code again only where something it has read has changed"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [8869, 8944, 9067, 8538]
---

# The type analysis walks code again only where something it has read has changed

## Problem

The analysis in `src/ir/analysis/object-flow/` finds the types that the compiler leaves open. It walks every function of the program again and
again until a round adds nothing. In Acorn those are 28 rounds over 361 functions, and most of the later ones add fewer than 400 of more than
100,000 values. In three.js (60,000 lines) they are 26 rounds over 1,921 functions.

## Implementation Plan

- New module `facts.ts`: a `Fact` is something that the analysis finds out and that only grows. It knows which code has read it, and makes that
  code due when it changes. `Walk` is a statement at the top of the file or the body of a function in one context.
- `Cell` is a `Fact`. What the analysis keeps outside of cells gets facts of its own: the flags of an object, the names and moments of its
  properties, hidden and global names, the contexts of calls, whether code outside has run.
- `Evaluation.round` walks what is due, in the same order as before. An audit needs every walk, so it still gets full rounds.
- The last round walks all code and has to add nothing. A read that nobody noted costs a round and does not make a result wrong.
- `Growth.values` counts values alone, for the limit in `sealed-layouts.ts`; `Growth.count` counts every change.
- What goes away: the counting by hand at each change (`growth.count++` in `objects.ts` and `names.ts`), and `PropertyValues.settle` no longer
  tells its caller to count.
- Acceptance: same bytes for Acorn, three.js and the programs of `scripts/prepared-byte-identity.mts`; the full round adds nothing for every
  program of `tests/fixtures/type-view/programs`; the rounds take less time; `facts.ts` is the only place that knows who has read what.

## Result

Measured on 2026-12-25 on main `d2ee0c1967`, 4 cores, Node 25.9, one compile at a time:

| | Rounds before | Rounds after | Bytes |
| --- | --- | --- | --- |
| Acorn 8.19 | 3.4 and 3.6 s | 2.3 s | the same |
| three.js 0.185 core, 60,007 lines (main `c907add871`, before the review's fixes) | 19.4 s | 10.1 s | the same |

The whole compile of Acorn takes 22.9 and 22.7 s before and 22.7 s after: the second that the rounds save does not stand out from the noise.

All 805 programs of `scripts/prepared-byte-identity.mts` give the same line as on main. The full round at the end adds nothing in Acorn, three.js
and every program of `tests/fixtures/type-view/programs`, also as a compiled program and as a script (`tests/issue-9523-walk-what-changed.test.ts`).

A review with fresh context found two gaps, both fixed: `AbstractObject.names()` did not note that it reads the accessors (the last round caught
it, now a test does), and the limit in `sealed-layouts.ts` counted more than values.

What is left: a few rounds in which one changed value makes most of the code due, and the second run of the analysis for classes with fixed
fields, which starts from nothing because it may assume more (`isCompiled`).
