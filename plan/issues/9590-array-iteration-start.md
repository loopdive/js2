---
id: 9590
title: "Prepared path: a loop over an array asks for its iterator once"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9122, 9296]
---

# #9590: the start of a loop over an array

## Problem

`for (const x of array)` starts with GetIterator, which looks for `array[Symbol.iterator]`. The Prepared path walks from the
array to Array.prototype twice: first to ask whether the realm knows every key on the way (`js.object.key-path-unresolved`),
then for the value (`js.object.get`). In TypeScript's own compiler that is 3.7 % of scan, parse and bind (CPU profile of the
compiled tsc 5.9.3, 2026-12-25), because its loops run over very short arrays.

## Implementation Plan

- `js.object.try-read-symbol-method(object, symbol)` (new, `src/runtime/wasmgc/values/symbol-method-read.ts`) answers the
  data property that the object or its prototype holds. Null means that the whole lookup has to answer: a getter, a longer
  way, an object whose keys the realm does not know.
- `wellKnownSymbolGet` (`dynamic-member-access.ts`) asks it first. It also takes over the question whether the realm knows
  the keys, which its two callers wrote out themselves (GetIterator and the String methods that ask their argument).
- Where the realm left out a member under that symbol, only the whole lookup answers, as before.

Acceptance: every row of `tests/issue-9590-symbol-method-read.test.ts` agrees with node, and nothing gets measurably slower.
Code quality: one function reads a well-known symbol's method, for both callers.

## Result

TypeScript 5.9.3, scan, parse and bind: 796 ms before, 775 ms after (setup and the other measurements: #9593, which landed in
the same PR).

