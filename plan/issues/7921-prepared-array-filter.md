---
id: 7921
title: "Run Array.prototype.filter with the Prepared realm's callback dispatcher"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: easy
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7798, 7808]
---

# Array.prototype.filter on the Prepared path

## Problem

On the IR-only standalone path, `Array.prototype.filter` is no algorithm of the realm, so every call of it, direct or
borrowed (`Array.prototype.filter.call(o, f)`), reaches the realm's built-in caller and aborts there ("call through a
value of a built-in the realm cannot call"). A local IR run of the ES5 scope on 2026-12-08 (main def0b56b, honest
oracle, standalone) failed 42 of the 44 ES5 filter files at that abort, and 2 more at compile time.

## Implementation Plan

- `src/ir/program/dynamic-array-callback.ts`: filter joins forEach and every (#7798). The module becomes one
  `Visitor` (Has, then Get and the callback's call for a present index, sharing one index key) and one `Iteration`
  per method in a `METHODS` table, so each method states only its loop and answer. §23.1.3.8: length is read, then
  IsCallable, then ArraySpeciesCreate(O, 0), then each selected element is CreateDataProperty'd at the next result
  index (a counter in its own slot).
- `src/ir/program/dynamic-array-species.ts` (new): IsArray and ArraySpeciesCreate, moved out of
  `dynamic-array-concat.ts` (#7808) so concat and filter share them instead of filter copying them;
  `defineIndex` (CreateDataProperty at an index) joins `indexKey` in `dynamic-array-like.ts` for both.
- `native-realm-catalog.ts` lists `filter` in `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`; `dynamic-prototype-methods.ts`
  registers it in `ARRAY_ALGORITHMS`.
- Code quality: no duplicated species or visit code; each method is one small function.

## Acceptance

- Two new differential tests in `tests/prepared-array-callback.test.ts` (holes and inherited indices, late
  insertion past the captured length, thisArg and receiver identity, the length → IsCallable order, an array
  receiver's `constructor` read and its TypeError, an abrupt callback), agreeing with Node.
- No pass → not-pass among the ES5 Array.prototype and touched String.prototype files; result below.

## Result

Local IR run (standalone, honest oracle) of the 290 ES5 files under `built-ins/Array/prototype/` and
String.prototype `concat`, `trim`, `lastIndexOf`, on this branch (base origin/main c19e34da), against the
2026-12-08 local run of main def0b56b on the same files: 216 → 257 passing, +41, all in `filter`; no pass → not-pass.
The three filter files still not passing fail on other gaps (`f.length = []` on an Array-prototyped object, and two
compile errors).
