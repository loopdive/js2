---
id: 10831
title: "reverse and fill keep a proven array"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [9115, 9888, 10807]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 63
  reason: "2027-01-01: the lowering of two more methods of proven arrays"
---

# `reverse` and `fill` keep a proven array

## Problem

As with `sort` (#10807), one call of `reverse` or `fill` makes ordinary arrays, with boxed numbers, of all arrays that get there. Reversing 100
numbers takes 637 ns, V8 needs 64.

## Implementation Plan

- Analysis (`analysis/object-flow/`): both are methods that proven arrays answer, `fill` with bounds that are numbers, `reverse` without arguments. They change the array and
  keep its length. Like `sort`, they take an array that can lack elements only if the console does not print it. The three groups of methods that
  ask this share one test in `proven-arrays.ts`.
- Lowering: `classes/proven-array-changes.ts`, a loop each over the reads and stores that proven arrays have.
- The bounds of `fill` are those of `slice`: both use `emitRelativePlaces` (`array-methods/relative-index.ts`).
- The loops count in f64, as an array can be longer than an i32 says. `sort` does so now too: behind 2^31 places it left the array as it was.

A `reverse` in JavaScript took 51 ns, and one that is a loop of the program itself is what this lowering gives. `join` is as fast in JavaScript
as it is now (2,598 and 2,668 ns), so it stays.

Acceptance: no case slower; answers those of the JS engine on both backends.

## Result

ns for 100 elements, WasmGC, best of 7 runs on 2027-01-01, main d6eb5b5262 against this branch, which contains #10807:

| case | before | after | V8 |
| --- | --- | --- | --- |
| `reverse`, numbers | 637 | 50 | 64 |
| `reverse`, fractions | 561 | 38 | 67 |
| `reverse`, objects | 533 | 64 | 78 |
| `slice().reverse()` | 2,110 | 113 | 174 |
| `fill`, numbers | 297 | 97 | 101 |
| `fill`, fractions | 449 | 75 | 136 |
| `fill`, objects | 277 | 193 | 99 |
| `fill` of 10 elements | 92 | 53 | 40 |
| `new Array(100).fill(0)` | 163 | 146 | 198 |

Three elements, one of them at index 20,000,000, reversed: 133 ms before, 96 ms after. The programs grow by 1 to 15 KB.

Tests: `tests/issue-10831-reverse-and-fill-of-proven-arrays.test.ts`.
