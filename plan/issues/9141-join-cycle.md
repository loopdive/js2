---
id: 9141
title: "An array that contains itself overflows the stack when it becomes text on the Prepared path"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: Array.prototype.join
goal: ir-full-coverage
related: [7147, 8142, 8590, 9039]
---
# #9141 — An array that contains itself overflows the stack when it becomes text on the Prepared path

## Problem

`var x = [1]; x.push(x); String(x)` is `"1,"` in node and on the ordinary pipeline. The Prepared path (main e5d6d88621,
2026-12-24) recurses until the stack overflows. Six tests of `tests/equivalence/issue-7147-nested-array-join.test.ts`
fail on it with `ir: true`.

## What node does (v22.24.0, measured)

ECMA-262 has no rule. V8 keeps a stack of the objects whose join is running (`CycleProtectedArrayJoin`) and answers the
empty string for one that is on it.

- `join`, `toString` and `toLocaleString` share the stack, whatever their separators are, for every receiver: an array,
  an array-like (`join.call(o)`), a TypedArray, a proxy. A proxy is not its target.
- `length` is read and the separator converted before the stack is asked, so both run again in the inner call, and a
  separator whose `toString` joins the same array gets the whole text.
- A join that throws leaves the stack.
- An element's getter or a proxy's trap that joins the same array gets the empty string too, before any element that is
  an object is seen.

## Implementation Plan

Source: `src/codegen/array/array-join-cycle.ts` (#7147), whose stack is a linked list of frames in one global. The IR
keeps that shape and drops its casts, its handling of receivers without identity and its second kind of `try`.

- `src/runtime/wasmgc/values/join-stack-bodies.ts`: the frame type and the bodies of `js.object.join-enter` (is the
  object running? else push it) and `js.object.join-leave`.
- `src/backend/wasmgc/resources/native-realm-join-stack.ts`: their reservation, as `native-realm-sum-precise.ts`; only a
  program that calls the contracts has them.
- `unlessJoining` in `src/ir/program/joined-text.ts` puts a visit of elements between the two, with the existing
  `closingOnThrow`. `joinElements` of `dynamic-array-join.ts`, the one loop of the three methods, is its only caller.
- `%TypedArray%.prototype.join` asks the stack too: its elements run no code, but a `toLocaleString` of the same array may
  be running around it.

A join pushes its object before the first element, not at the first one that is an object: a getter or a trap can join
the array again before that. The price is one small allocation per join, not per element.

Acceptance: the six tests pass; a comparison with node of every case above; test262's join, toString and toLocaleString
directories keep their passes; programs that never join keep their bytes; no measurable cost.

## Result

- With `ir: true` on standalone the six tests no longer overflow and agree with node (`tests/issue-9141-join-cycle.test.ts`
  compares every case above). The linear target of the Prepared path gets the same stack.
- test262, IR path: 120 of 120 files of join, toString and toLocaleString under Array.prototype and
  %TypedArray.prototype% pass before and after.
- Speed, best of 60, three interleaved runs of base and head on a shared 4-core machine: `join` of 100,000 numbers
  5.7-6.5 ms before and 5.6-5.9 ms after; of 1,000 arrays of three 0.19-0.20 and 0.18 ms; 100,000 joins of a
  three-element array 14.6-15.3 and 12.9-14.1 ms. The join stack does not show.
- Size: a program that joins grows by about 220 to 350 bytes. Of the 805 programs of `scripts/prepared-byte-identity.mts`,
  804 keep their bytes; row 804 is the one that joins.

The rows of the exact sum's contracts (#8359) moved from `native-source-objects.ts` to their resource, where the join
stack's are too.

## Left

- As in #7147, a Wasm trap (a stack overflow in an element's `toString`) runs no handler, so the joins it cuts off stay
  on the stack: an embedder that catches it and goes on sees "" for those arrays.
- `String(new Proxy([1, 2], {}))` ends at the run-time abort "call of a Proxy" with or without this change.

## Review

A review with fresh context found one wrong answer: a TypedArray's `join` inside its own running `toLocaleString` joined the
elements again. Every join asks the stack now, which also removed the exception for TypedArrays. Fixed, with a test.
