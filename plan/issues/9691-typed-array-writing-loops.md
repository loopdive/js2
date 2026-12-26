---
id: 9691
title: "Loops that write typed arrays run on plain numbers behind one test"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: performance
language_feature: typed-arrays
parent: 9569
depends_on: [9680]
---

# #9691 — Loops that write the elements of typed arrays

## Problem

A loop that reads arrays runs on plain numbers and begins again in general at the first element that is no Number (#9074,
#9680). After a write it cannot begin again, so a loop that writes one element is general as a whole: filling 1,000 bytes
of a `Uint8Array` that comes from outside takes 18.4 µs, V8 0.8.

## Implementation Plan

- A write of a Number to a typed array cannot fail: at an index it lacks it does nothing, and it calls no code of the
  program. So with typed arrays alone the copy on numbers never has to be left. Where the test fails, the loop
  is what it was before: general, or on numbers without the elements (#9050).
- A read cannot fail either, if nothing tells the undefined of an element that is lacking from a NaN: every operator
  that calculates makes a NaN of it. `analysis/lacking-elements.ts` proves that; a loop that compares an element with what may be undefined too, or keeps one for the code behind it, stays general.
- `steadyArraysOf` collects the writes beside the reads. The test in front asks `typed-array-held-length`, which is -1
  for everything but a typed array of Numbers with the realm's `length`; reads and writes then take an i32 place.
- The reading loops of #9680 use the same three contracts, so the element read no longer tests for BigInt arrays, and the
  helper that #9680 added for it goes.

## Acceptance criteria

- Same answers as node for every kind of typed array, places that are lacking, overlapping views, swaps and shifts
  (`tests/issue-9691-typed-array-writing-loops.test.ts`).
- A program without typed arrays gets no second copy of a writing loop.
- Code quality: one analysis and one copy for loops that read and loops that write.

## Result

Microseconds for 1,000 bytes of a `Uint8Array` that comes from outside (2026-12-26, WasmGC, best of 40 rounds): fill 18.4
before, 6.1 now, V8 0.8 to 1.0.

Known gap, as before: a write through a proxy of a typed array converts an object to a Number once less than node does.
