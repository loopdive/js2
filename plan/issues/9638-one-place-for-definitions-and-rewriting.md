---
id: 9638
title: "Definitions, value types and the rewriting walk have one place each"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [9523, 9544, 9583]
---

# Definitions, value types and the rewriting walk have one place each

## Problem

On the branch of issue 9583 the same three things are written again and again under `src/ir/`:

- the map from a value to the instruction that defines it: seven copies beside `definitionsOf`,
- the map from a value to its type: five copies beside `irValueTypes`,
- the walk that rewrites every buffer of a function and keeps what did not change: ten copies beside `rewriteBlocks`,
- the list "the blocks and the states of an async plan": six copies beside `forEachBodyInstruction`.

## Implementation Plan

- `src/ir/analysis/value-definitions.ts` owns `definitionsIn` (any buffers) and `definitionsOf` (the blocks of a function).
- `irValueTypes` stays where it is and answers in block order, as the copy in `async-linear-prepare.ts` did.
- `src/ir/passes/rewriting.ts` moves to `src/ir/core/`, because `src/ir/program/` uses it too, and gets `mapBodies` for passes that decide before they go into an instruction; those that decide after it use
  `rewriteBlocks`.
- `buffersOf` in `src/ir/core/node-questions.ts` answers the blocks and the async states.
- A copy that also checks (`nativeAsyncCallableValueTypes`) or collects more in the same walk stays.
- Acceptance: fewer lines, same bytes for Acorn and the programs of `scripts/prepared-byte-identity.mts`, no new failing test.

## Result

Measured on 2026-12-26 against the branch of issue 9583 (`96d7fa7ab6`), Node 25.9:

- `src/`: 230 lines added, 481 removed, and 22 in the new file.
- Same bytes for Acorn (1,824,745, SHA-256 `8242488710758a90…`) and for all 805 programs.
- Compile time of Acorn: 32.5 s after, 32.7 s before, one run each at the same time: no difference.

## What a shared solver for number ranges would bring

Measured the same day with a trial build, Acorn, 7,637 f64 values that are no constants:

| What the ranges know | Values with a range | Size of the program |
| --- | --: | --: |
| As it is | 964 | 1,824,745 |
| Also arguments and results of calls (161 of 496 functions have only known callers) | 968 | 1,824,489 |
| Also bounds of the collection operations and the argument count | 1,246 | 1,824,695 |
| Also of iterator positions and character codes, which can be NaN or infinite (upper bound, not sound) | 1,829 | 1,824,695 |

The rows with the bounds were run without the calls. The program hardly changes, so
ranges are not what limits Acorn. The largest group without a range are 1,609 values that come out of a value of unknown type
(`js.number.unbox`): there the type of the value is missing, not its range.
