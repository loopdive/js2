---
id: 9680
title: "Loops over typed arrays from outside run on plain numbers behind one test"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, runtime
language_feature: typed-arrays
goal: performance
parent: 9569
related: [9074, 9050, 9490, 10111, 10125]
loc-budget-allow:
  # 2026-12-31: two prototypes name the property that marks them as unchanged. The table of all prototypes is this file.
  - src/runtime/contracts/native-realm-catalog.ts
origin: "Project lead, 2026-12-26: guess typed arrays too and use the guesses, with one check and a fallback path where the assumption is wrong."
---

# #9680 — Loops over typed arrays from outside

## Problem

A function that takes a typed array from outside its module asks at every element whether the value is a typed array,
which kind it has and how long it is. The length alone goes through the property tables of the array and its two
prototypes to a getter: 80 to 107 ns for each read. A sum over 1,000 bytes takes 190 µs, V8 needs 1.1.

Loops that only read have a copy that runs on plain numbers behind one test (#9074), for dense arrays only. A loop that
writes has none, because it cannot start over after a write.

## Implementation Plan

**The length** (`typed-array-length-read.ts`). `js.object.typed-array-read-length` answers it as a number, or NaN where
the general read has to answer. It answers where the array has no property of its own and its two prototypes are as the
realm made them. The guard mark of %RegExp.prototype% and %String.prototype% says so (`NativeRealmIntrinsic.guarded`):
every write to a guarded object clears it. One way did not: a [[Set]] that creates a property on another object than the
one it looked at (`Reflect.set({}, "length", 1, prototype)`, `super.length = 1`). It does now.

**Loops that only read.** The copy of the loop stays as it is. In a program that holds typed arrays, its three realm
functions are `steady-length`, `steady-elements` and `steady-number` (`steady-array-bodies.ts`), which take a dense or a
typed array. Other programs keep the ones for dense arrays and compile to the same bytes as before.

**Loops that write.** A write of a Number to a typed array cannot fail and calls no code of the program: at a place the
array lacks it does nothing. So with typed arrays alone the copy never has to be left.

- A read cannot fail either if nothing tells the undefined of a lacking element from a NaN.
  `analysis/lacking-elements.ts` proves that; other loops stay general.
- The test in front asks `typed-array-held-length`: -1 for anything but a typed array of Numbers with the realm's
  `length`, in bounds and with a buffer that may be written.

**Held bytes** (`typed-array-held-bytes.ts`). A whole `Uint8Array` is held as its byte sequence, so an element is one
array access and no test of its kind.

Reused, and duplicates removed:

- one test of the guard mark (`hasGuardMark`), written out three times before;
- one place that says which operations are on two Numbers (`analysis/dynamic-operations.ts`);
- `guardedNumberLoops` handles loops with and without elements, reading and writing, in one path;
- one read and one bounds test for the elements of a typed array;
- the array programs of the tests of #9074 are a helper that the new tests share.

## Acceptance criteria

- Same answers as Node for every kind of typed array, views, NaN, BigInt arrays, detached, resized, shared and immutable
  buffers, changed prototypes, subclasses, proxies, lacking places and overlapping views (`tests/issue-9680-*.test.ts`).
- A program without typed arrays compiles to the same bytes as before.
- Loops over dense arrays do not get slower.
- Code quality: one analysis and one copy for all these loops, no second bounds test or element read.

## Result

Microseconds for 1,000 bytes of a `Uint8Array` that comes from outside, 2026-12-31, Node 25, best of 40 rounds.
"Before" is main at c3ff185da4.

| loop | before | WasmGC | linear memory | V8 |
| --- | --- | --- | --- | --- |
| sum | 190 | 6.0 | 4.8 | 1.1 |
| hash with `Math.imul` | 193 | 8.6 | 6.9 | 1.3 |
| fill | 192 | 10.2 | 7.3 | 2.2 |
| CRC-32 | 198 | 15.8 | 11.9 | 9.9 |
| 32 bits from four bytes, in a function of its own | 59 | 19 | 17.7 | 1.4 |

A loop that leaves its copy late has done that work for nothing, as with dense arrays before. At most that is one run of
the fast copy.

Not in this change: a function that gets the array handed on tests it again at every call (last row).

Known gap, as before: a write through a proxy of a typed array converts an object to a Number once less than Node does.
