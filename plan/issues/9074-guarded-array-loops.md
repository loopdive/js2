---
id: 9074
title: "Prepared path: a loop that only reads arrays takes their elements as Numbers and starts over at the first that is none"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [3760, 7683, 9025, 9050]
---

# #9074: sums and searches over arrays with elements of unknown kind

## Problem

```js
function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
```

Nothing proves that `a` is an array or that it holds Numbers, so each pass asks what `a` is, puts the index in a box,
reads the element, asks for its kind and may concatenate. #9050 tests what comes into a loop, but an element is only
seen while the loop runs.

## Implementation Plan

ADR-0023, decision B: where nothing observable has happened yet, a failed guess starts over on the general loop.

| Module | Change |
|---|---|
| `src/ir/analysis/steady-array-reads.ts` | new. The member reads of a loop as reads of an element or the length of arrays that the loop does not change; whether an instruction runs unseen |
| `src/ir/analysis/number-loops.ts` | such reads count as Numbers if the loop calculates with each of them and nothing in it can be seen |
| `src/ir/program/guarded-number-loops.ts` | tests in front that each array is dense, reads elements and length without a box, leaves the copy at an element that is no Number |
| `src/backend/wasmgc/resources/native-realm-arrays.ts` | the rows of the operations on dense arrays move here from `native-source-objects.ts`, with the three new ones |
| `src/runtime/wasmgc/values/one-step-access-bodies.ts` | bodies of three realm operations: the elements of a dense array, its length, the Number at a place |

- **Reused:** the test, the copy and the slots of #9050; `requireDense` and `denseLocals` of the dense arrays.
- **Why the loop may start over:** it holds only kinds of instructions that compute, on a list of their own: `effectsOf`
  counts a conversion to a string as pure, but it may call the program. It writes no object, calls nothing and throws nothing, so no one can tell that the
  first passes ran. The variables the copy writes are its own, and those it writes in place are put back.
- **Why one test in front is enough:** as nothing is written or called, a dense array stays the same dense array.
- **Where a guess about an element fails**, the loop that starts over is the one #9050 builds, so its variables may
  stay on f64.
- **What is a Number at a place:** a Number that the array itself holds. A hole, an index that is no place and any other
  value leave the copy, and so does a NaN, which spares a second answer.
- **When the guess is made:** the loop calculates with every element it reads. `a[i] === x` alone and `text + a[i]` say
  nothing about the element.
- **Quality criterion:** no second analysis and no second copier: one more fact in the analysis of #9050.

## Result

ms for 200 calls over 1,000 elements, base `de3b45392` (main and #9050), 2026-12-24, node 22.24.0:

| Loop | V8 | before | after |
|---|---|---|---|
| sum of the elements | 0.11 | 3.78 | 0.65 |
| the largest element | 0.11 | 4.56 | 0.80 to 1.40 |
| how many are 5 | 0.15 | 1.57 | 0.30 to 0.64 |
| a string after 1,000 Numbers | 1.07 | 3.06 | 4.32 |

The last one pays for both loops: 1,000 passes on Numbers, then all in the general loop.
Loops with a typed array or a string as the first element cost what they did. Modules of these programs grow by 0.5 kB.

## Limits

- Loops that write arrays or objects, or call a function, are as they were.
- An element that is itself read from (`m[i][j]`, `a[i].x`) keeps the loop as it was.
