---
id: 9718
title: "Prepared path: unchanged array lengths, unshift and loops over arrays in one step"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9296, 9593, 9695, 9707]
---

# #9718: unchanged array lengths, unshift and loops over arrays in one step

## Problem

A profile of TypeScript's parser and binder on the Prepared path shows three operations on arrays that take the general way:

- `list.length = n` where `n` is the length the array has. `parseList` and the binder write it back without a look. The general
  Set searches the table of the array and runs ArraySetLength.
- `list.unshift(value)`: a Get, a Set and a test for a hole for each element that moves.
- A loop, and an array method on `this`, ask whether the value is undefined, null, a boolean, a number, a string, a symbol, a
  function or a proxy before they find that it is an object.

## Implementation Plan

- `src/backend/wasmgc/program/array-length-writes.ts` (new, beside `array-reads.ts`, same form): a Set of `length` goes through
  `__write_array_length`, which returns at once where the entry of a writable `length` holds this very value. Everything else
  is the general Set.
- `one-step-access-bodies.ts`: `buildUnshift` is `buildPush` with a move of the elements; both are `buildInsert`.
- `dynamic-array-push.ts`: `insertOne` is what push did, for unshift as well. It uses `unlessAnsweredByRealm`, which
  pop and shift use already, in place of its own copy of these steps.
- `dynamic-array-like.ts`: `objectFirst` asks for an ordinary object before the other kinds, for loops and array-likes, with the
  test of `ordinaryOr`: an object that is linked to a proxy is of the proxy kind and has the carrier of an ordinary one.

Acceptance: both test files of this issue agree with node on lengths that cannot be written, subclasses, frozen arrays, holes,
changed prototypes, proxies and iterators that the program defines. Code quality: no second copy of push, one way for the
operations that the realm answers at once.

## Result

TypeScript 5.9.3, scan, parse and bind, Node 25.9, sum of the best round per input, 2026-12-31, main at c3ff185da4, processes
of both builds in turns: 753 to 775 ms before, 724 to 734 ms after (four processes each). All answers are the same as Node's.

Tried and left out, both under 1 % in TypeScript: number keys of literals that share the kept index keys, and a memory of
prototypes that lack a key.
