---
id: 9673
title: "Prepared path: bitwise operations, switches and range tests take small integers without an f64"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9296, 9412, 9558, 9614]
---

# #9673: flags stay integers

## Problem

TypeScript tests and combines flags all the time (`node.flags & 64`, `flags |= x`), switches over `node.kind` and asks for
ranges (`ch >= 48 && ch <= 57`). After #9558 a small integer still became an f64 there: `x & 64` converts it, adds the bias of
#9412, converts back and compares; the key of a `switch` is truncated, converted and compared; and the second comparison of a
range takes its value from a local that hides the read. 46 of 774 ms of the profile of scan, parse and bind (2026-12-26).

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/lowering/binary-instructions.ts` | each operand is converted right after it is computed, so no local for the right one |
| `src/backend/wasmgc/lowering/wasm-int32-coercion.ts` | `int32CoercionEnd` recognises what `emitWasmInt32Coercion` emits |
| `src/backend/wasmgc/program/small-integers.ts` | ToInt32 and the key of a `switch` are uses of a small integer; a read that has tested for one takes the use into its arms |
| `src/backend/wasmgc/program/integer-locals.ts` | a local read only by ToInt32 is an i32; an f64 local that only passes a value on goes |
| `src/backend/wasmgc/program/i32-switch-calls.ts` | `switchKey`, taken out of `switchEntry`, is shared |

Acceptance: every row of `tests/issue-9673-words-without-an-f64.test.ts` agrees with node, nothing gets measurably slower.
Code quality: one recogniser for each emitted pattern, next to its emitter or its first user.

## Result

Base: PR 9356 with #9597, #9614 and main (`fbdb2097e2`), 2026-12-26, 4-core cloud box, Node 25.9.

- Conversions from and to f64 in TypeScript's scan, parse and bind: 46 to 27 ms.
- TypeScript as a whole, sum of the best time per input, builds in turns, with #9360 as well: 742 to 723 ms (six processes) and
  776 to 763 ms (seven processes). About 2 %, near the noise.
- `pnpm run check:speed`: all between 1.04 times as fast and 1.01 times as long.
- Tried and dropped: asking for ordinary objects first in ToBoolean brought nothing.

## Review

An independent review (2026-12-26, fresh context, diff and plan) compared about 400 functions with node and found one wrong
result: the shorter way of a `switch` skipped the stores to the local of the key, which is the program's own variable in
`const y = +x; switch (y) { case 1: r += y; }`. It now writes both locals; a row covers the variable read in and after the
`switch`, in loops and blocks. Also done after it: the key is found with `local.tee` too, so functions that switch at their top
level take the shorter way; one recogniser of conversions for both passes; stale comments and names of the removed f64 local;
a check that a `switch` takes the integer. Evaluation order, ToInt32 at all edges and the retyped locals held.

The row "a code unit is a value or an index without an f64" of `tests/issue-9558-small-integers.test.ts` was red on PR 9356
together with #9558: with the types of that PR the sample's function answers an f64 and boxes nothing. The sample now answers a
Number or a text.
