---
id: 10877
title: "A read of `length` asks a dense array before the other kinds"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: performance
sprint: current
related: [9968, 10025, 9680]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 31
  reason: "2027-01-01: the read of `length` gets a question of its own. Its helper is shared with LengthOfArrayLike, whose own copy is gone."
---

# A read of `length` asks a dense array before the other kinds

## Problem

`array.length` on a value of unknown kind tested for a string, number, boolean, null, symbol, function, proxy and typed array before it
came to the array, and boxed the length, which the loop around it unboxed again. In tsc 5.9.3 the arm behind these tests took 2.6 % of
the time of a project with very large types, and `some`, whose loop reads the length on each turn, 5.4 % (sampled 2027-01-01).

## Implementation Plan

- An array's `length` is a data property of its own that cannot be deleted or become an accessor, so the number that a dense array
  holds is the answer, whatever its prototypes are. A proxy of an array is no dense array.
- `dynamicMemberRead` asks for a string and then `js.object.dense-length` for the constant key `length` where the receiver may be an
  object and the program has arrays. Any other value takes the chain of kinds as before. Tests that force misses leave it out.
- The string comes before the array: a version of a function for strings (#9569) folds the test and has no question left. The guess
  itself takes `dense-length` for the use of an array, so behind a failed test for a string it does not count any more. Without these
  two, loops over the characters of a string took 3 to 6 times as long.
- `lengthOfUsualArray` made the same choice for LengthOfArrayLike. Both use `whereDenseLength` in the new module `dense-lengths.ts`,
  which also takes `withDenseLength` out of `dynamic-array-like.ts`.
- Acceptance: answers as node for arrays of every form and for other values on both backends; loops over strings keep their versions
  and their time.

## Result

Linear backend, `clang -O3` without training (2027-01-01, main 563c37da64), ns per read, before and after:

| value | before | after | Node 25.9 |
|---|---|---|---|
| array | 7.0 | 3.9 | 3.6 |
| text | 3.2 | 3.1 | 3.2 |
| `{ length }` | 8.9 | 9.1 | 3.3 |
| typed array | 7.1 | 8.0 | 8.8 |
| object without it | 12.9 | 12.8 | 5.0 |

- `some` over 64 objects: 14.5 -> 10.2 ns per element (Node 5.2).
- Loop over the characters of a string of 22 (`hash`): 23 -> 21 to 24 ns; two strings compared by their characters: 65 -> 62 to 64 ns.
- The programs keep their size (801,616 bytes for the first).
- A typed array pays one more test: 0 to 0.9 ns, no more than the runs differ among themselves.
