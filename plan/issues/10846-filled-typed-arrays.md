---
id: 10846
title: "`new Float64Array(n).fill(x)` stays memory of numbers"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9091, 9978, 10028, 10800]
layer-budget-allow-middle:
  count: 12
  reason: "2027-01-01: a new place in which `fill` is answered; the test of a method call that `fill` and `set` share is one function now"
---

# #10846 — `new Float64Array(n).fill(x)` stays memory of numbers

## Problem

The compiler knows a typed array as plain memory of numbers while it sees every use of it. A `fill` counted as such a use only as a
statement. In `const x = new Float64Array(1000).fill(1.5)`, the usual way to write it, the value of the call is used, so `x` became
an object of the realm, and each read a general one.

## Implementation Plan

- `arrays/typed-array-uses.ts`: `arrayWrite` finds a `fill` wherever it stands, `writeStatement` only as a statement, as before. Both
  read the parts of the call through one function. `isLengthOrWrite` is the test that `typed-array-flow.ts` and
  `number-parameters.ts` each had.
- `analysis/object-flow/number-memory-uses.ts`: memory answers such a call. The flow of the objects already knew that it gives the
  array itself.
- `arrays/number-buffer-writes.ts`: `lowerFilledArray` fills the array and gives it as the value.
- `functions/typed-array-flow.ts`, which follows arrays that are a bare buffer, asks for the statement and no longer for the name of
  the method alone: such a buffer has one name, and the value of `fill` would be a second.
- Done when the arrays of such programs are no objects of the realm, on both backends, and when everything else that has a `fill`
  (a missing array, another `fill` on the prototype, a class of the program, a value that is no number) answers as in the JS engine.

## Result

ms, best of 12 runs in three processes, Node 25, `--target wasi`, level 3, 2027-01-01, main 82ad2a79e4 with #10754:

| 20 million reads of 1,000 elements | before | after | V8 |
| --- | --- | --- | --- |
| a filled array at the top level | 775 | 51 | 13 |
| in a function | 166 | 48 | 12 |
| in a property of a class | 273 | 49 | 12 |

The rest to V8 is not the array: V8 runs WebAssembly that is called only once in its quick first compiler to the end. With
`node --no-liftoff`, which compiles it well from the start, the three take 14, 14 and 15 ms (before: 724, 133 and 196).

A `Uint8ClampedArray` is an object of the realm as before, whatever the program does with it.

Tests: `tests/issue-10846-filled-arrays.test.ts` (11 programs whose arrays stay memory and 11 others, each on both backends and in
the JS engine); 27 older test files about typed arrays pass.

## Review

A review with fresh context ran about 220 programs, 40 of them random, and found no wrong answer. It found that two files had the
same test for the uses that memory answers, and two others the same pair of calls. Both are one function now, and a branch for
bare buffers that nothing could reach is gone. One of the test programs did not test what its name said; it is two now.
