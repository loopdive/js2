---
id: 8963
title: "An int32 argument or result goes from function to function as an f64"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [8851, 8891, 8886, 8965]
---

# #8963 — an int32 argument or result goes from function to function as an f64

## Problem

`narrowIntegers` (#8851, #8891) computes int32 and uint32 numbers of a function as i32, but only within the function. A
parameter that every call gives an int32 arrives as an f64, so the function knows no range for it: the index
`NODE_KEY[base + idx]` with `base = node * 16` stays an f64 sum that has to be tested for being an integer, and the caller
converts its i32 to an f64 for the call. In btree-index that is every function of the tree.

## Implementation Plan

- `src/ir/analysis/known-callers.ts`: the functions that run by direct calls of the program only. One that is exported, that
  something else names (a closure, a global), that suspends, that a suspending function calls or that nobody calls is not
  among them.
- `ProgramRanges` already joins what is written to a global or a number buffer over the whole program. The parameters and the
  result of a function with known callers become two more kinds of places, with the arguments and the returned values
  as what flows to them. `IntegerRanges` reads all four through one interface.
- `src/ir/analysis/word-calls.ts` decides once per program which f64 parameters and results are words: every value that flows to
  them is an int32, or every one is a uint32. `WordValues` and `narrowIntegers` ask it for the function itself and for each call, so
  the two sides of a call cannot disagree.
- No change of the selector, of the front end or of a backend.

## Acceptance criteria

1. The signatures in the tests have an i32 where every call hands over an int32 or a uint32, and none where one call hands over a
   fraction, NaN or `-0`.
2. Programs with recursion, uint32 values, swapped arguments, globals written in the callee and early returns answer as Node does
   on both backends.
3. btree-index gets faster, and none of the other five programs slower.
4. Code quality: calls are places of the existing fixpoint, not an analysis of their own, and one module decides the signature.

## Result (2026-12-24)

Time on linear memory compared with V8 running the same JavaScript, median ratio of modules run in turn, below 1.0 is faster than V8.
"Before" is main with #8965 and #8998.

| Program | Before | Now |
| --- | --- | --- |
| btree-index | 2.32 | 2.00 |
| sha256-merkle | 0.76 | 0.66 |
| lz77-codec | 0.79 | 0.78 |
| raytracer | 0.66 | 0.65 |
| nbody-sim | 1.05 | 1.05 |

The module of btree-index is 6,898 bytes instead of 7,634. A program of 150 functions that hand int32 numbers to one another takes 1.65 s
to compile, as before.

## Tests

`tests/issue-8963-integers-between-functions.test.ts`: when all callers of a function are known, the signatures of six
functions, and 13 programs against the JS engine on both backends, one of them with a generator as the caller. Each condition of
the analysis was removed once to see that a test fails.
