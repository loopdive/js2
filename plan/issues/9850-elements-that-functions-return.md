---
id: 9850
title: "Number arrays again for the results of map, filter, slice and of functions that return an element"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [8537, 8968, 9091, 9377, 9393, 9554, 9562]
---

# #9850 — Number arrays that JavaScript files lost

## Problem

Since #9554 js2's own flow says what the values of a JavaScript file are. Three things TypeScript guessed were lost with
it, and arrays of numbers fell back to the realm's hash tables (34 tests fail on main; no test of a pull request runs them):

- **`a.map(f)`, `a.filter(f)`, `a.slice(1)`**: the flow says "object", so nothing told what the elements are.
- **A function that returns an element**: `a[i]` may be missing, so the result was "number or undefined", which is no
  single type. `function min(a) { … if (a[i] < m) m = a[i]; … return m; }` took 19,862 bytes instead of 361.
- **An element that is never stored**: `d[2]` has the type `undefined`, although it is an element of an array of numbers.

## Implementation Plan

- `array-element-inference.ts`: a result of such a method that nothing is known of is taken for numbers. This is an
  assumption, as for arrays between functions (#9302): `isProvenUse` in `source-number-vectors.ts` proves it.
- `found-types.ts`: a call or a function has the type of its values where each undefined it can give is that of a missing
  element, as variables have already. Variables and functions ask each other through `leastFixpointOfQuestions`, which
  replaces the map of answers there.
- `proven-numbers.ts`, `number-consumers.ts`: a read of an array that is proven to hold numbers needs no type of its own.
- Acceptance: the tests of #8537, #9091 and #9393 pass; an undefined stays one in every form of use; no duplicated rule.

## Result

- Tests: `issue-9850-elements-that-functions-return.test.ts` compares 10 forms of functions and 3 kinds of arrays with
  Node on both backends, in 13 uses that tell `undefined` from NaN. One row of #9377 moves to the programs that are
  vectors: its result was right and its array is one.
- 805 proving programs: the same bytes as on the base (PR head 9f8f566d6f, 2026-12-26).
- `map`, `filter` and `slice` of 100,000 numbers, 20 rounds, best of 5: 49 ms instead of 201 on WasmGC (1,794 bytes
  instead of 90,120), 31 ms instead of 220 on linear memory. Node 22: 84 ms.
- A review with fresh context compared about 3,450 more results with Node and found no wrong answer of this change.
- Not repaired here, on main too: an exported function that returns a missing element hands JavaScript NaN.
