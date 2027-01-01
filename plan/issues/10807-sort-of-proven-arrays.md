---
id: 10807
title: "sort keeps a proven array"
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
related: [8537, 9115, 9944, 9979, 10794]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 104
  reason: "2027-01-01: the lowering of one more method of proven arrays; the merge sort itself is shared with the number vectors"
---

# `sort` keeps a proven array

## Problem

A proven array (#9115) answers `map`, `filter`, `join` and others, but not `sort`. One call of it makes an ordinary array of each array that
gets there, with its numbers in boxes, and every other access of these arrays gets slow as well. `a.slice().sort((x, y) => x - y)` of 100
numbers takes 11,660 ns, V8 needs 5,227.

## Implementation Plan

- Analysis (`analysis/object-flow/`): `sort` with one function of the program, or with nothing where the elements are primitive values, is a
  method that proven arrays answer. It changes the array, and never its length. Undefined and holes, which a proven array does not tell apart,
  go to the end. The console shows the difference, and so does the length where the comparison function shortens the array: `sort` stores undefined
  behind the new end, and no hole. So an array that can lack elements stays an ordinary one if it is printed or gets shorter.
- `sort()` converts the elements and not the array (`conversions.ts`), as `join` does.
- Lowering: `classes/proven-array-sort.ts` copies the elements into a vector, sorts that, and stores them. A comparison function that changes the
  array, or throws, finds what the specification says.
- The merge sort is the one that number vectors have (`arrays/vector-merge-sort.ts`, #8537), for elements of any type now. No second one.

Written in JavaScript, which step 3 of the slim-down proposal asks for where it is as fast, the same merge sort took 7,719 ns. So this one
stays in the IR.

Acceptance: no case slower; answers those of the JS engine on both backends.

## Result

ns for one sort of a copy of 100 elements, WasmGC, best of 7 runs on 2027-01-01, main 0009f7fe39 against this branch:

| case | before | after | V8 |
| --- | --- | --- | --- |
| numbers, `(a, b) => a - b` | 11,660 | 3,245 | 5,112 |
| fractions, `(a, b) => b - a` | 14,604 | 3,187 | 7,279 |
| a function with two `if`s | 12,622 | 1,919 | 6,095 |
| a function with a name | 12,991 | 6,542 | 5,219 |
| objects by a field | 12,586 | 3,946 | 5,203 |
| texts, `sort()` | 16,156 | 6,876 | 5,305 |
| numbers, `sort()` | 18,668 | 6,796 | 7,314 |
| in place, nearly sorted | 9,431 | 2,416 | 1,567 |

Each of these programs grows by 3 to 9 KB. Three elements, one of them at index 20,000,000: 232 ms before, 106 ms after.

Tests: `tests/issue-10807-sort-of-proven-arrays.test.ts`. Five rows of other tests took `sort` as the example of a method that refuses a proven
array or an instance; they use `reverse` now, or expect the layout.
