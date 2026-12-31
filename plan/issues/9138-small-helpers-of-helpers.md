---
id: 9138
title: "A small helper stays a call when it has a loop or no result, or calls another small helper"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: high
task_type: performance
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [8888, 6921, 3213]
---

# #9138 — a small helper stays a call when it has a loop or no result, or calls another small helper

## Problem

Hand-written scanners and parsers consist of helpers of a line or two that call one another:

```js
const codes = new Uint8Array(4096);
let pos = 0;
function peek() { return pos < 4096 ? codes[pos] | 0 : -1; }
function skipBlanks() { while (peek() === 32) pos++; }
```

`inlineSmall` replaces a call of a small function by a copy of its body (#8888). Four things kept such helpers out:

- **The order.** Functions were visited as they stand in the module, so `skipBlanks` could be copied with its call of `peek` still in it.
  Whether that happened depended on which one the source writes first.
- **No result.** The body had to return exactly one value.
- **A loop.** `while.loop` and `for.loop` were refused, since a copy would have shared its loop's label with a loop of the caller.
- **The size.** Ten operations are less than a one-line helper that takes in another one.

## Implementation Plan

All in `src/ir/passes/inline-small.ts`:

- **Callees first.** `strongComponents` gives the functions in an order in which each comes after the ones it calls, and says which call
  themselves. So what is copied has no replaceable call left. That takes the place of a search from every function for a way back to
  itself.
- **A callee that got too large is copied as it was.** Without this a helper that is used a lot and calls another one on a rare way
  out would take in that one and stay a call itself.
- **A function may return nothing.** Its call has no result to rename.
- **A copy has labels of its own**, moved up by the range of the caller's labels, as its slots are. `guarded-number-loops.ts` has the two
  functions for that; they move to `src/ir/core/labels.ts`, and `branch-on-operands.ts` and `number-loops.ts` use them instead of
  their own ways to find the labels. With it loops, labeled blocks and jumps are allowed. A `switch` stays refused, because it has a slot.
- **Sixteen operations** instead of ten, for a callee with few calls. `peek` above has 12. `skipBlanks` has
  17 after it took in `peek`: it stays a function, but its loop calls nothing any more.
- **A copy with a loop, or of more than ten operations, costs more than the call.** So it has to save something where the time goes:
  - The callee has at most 20 calls.
  - It calls no function itself, or the caller would still have to save its registers around that one. An operation of the runtime that
    runs no code of the program does not count (`runtimeOperation`): most of them become a few instructions.
  - No loop stands beside the call, in the same function or in the same pass of a loop around both: the time goes into that loop.
    `callPlaces`, which knew what a loop repeats, answers this too, so the walk that replaces the calls no longer passes the place of
    each one along.
- The growth that a small caller may always have rises with the limit, from 20 to 32 instructions.
- What crosses a host boundary is looked for while the size is counted. That replaces a walk over the whole module, and it also sees what
  the callee took in from its own callees.
- A function that builds a string in place stays a call. One such slot names another by its number, and the string costs far more than
  the call.
- The larger copies that a profile selects stay as they are, without loops.

## Acceptance criteria

1. A chain of small helpers becomes one body in any order of the source.
2. Helpers with loops and without results are copied, and every program answers as the JS engine does on both backends.
3. No program of the benchmark sets gets slower, and their modules do not grow by more than 0.2 % in sum.
4. Code quality: one place that moves labels, no second walk of the module, no function with more parameters than before.

## Result (2026-12-25)

Time on linear memory compared with V8 running the same JavaScript, each module in processes of its own, below 1.0 is faster than V8.
Before is main at 41d010ca3.

| Program | Before | Now | Bytes before | Now |
| --- | --- | --- | --- | --- |
| a scanner of eight small helpers | 3.35 | 1.61 | 2,459 | 1,891 |
| 60 functions with 3,000 calls of four helpers | 1.09 | 0.47 | 20,378 | 4,398 |

Of 198 other programs, one is made of such helpers (a SAT solver, 1.2 times as fast on linear memory and 1.02 times on WasmGC,
with 380 bytes more). The others are the same byte for byte.

The copies of loops matter for an evaluator of expressions whose helper that skips blanks has 14 operations: with #9128 and #9139, which
it needs too, it takes 0.91 of V8's time, and 1.3 if loops are refused.

The conditions on the larger copies come from measurements:

- Without the last two, 112 of the 198 got copies, mostly of a helper that ends in a remainder and calls a function for large numbers, next to
  the loops that take the time. Four programs got 5 to 24 % faster and two 17 and 28 % slower, in loops whose code had not changed: the
  engine had handed out the registers differently.
- Without the first, 3,000 calls of helpers with loops grew a module from 12.6 to 99 kB and made nothing faster.

## Limits

- **The first deep recursion runs out of stack earlier** where a recursive function takes in larger helpers outside of its arms, because
  their values make its frame larger: after 8,284 to 9,646 calls instead of 8,955 to 12,554 in four programs made for it. Once the engine
  has optimized the function, the depth is the same as before.
- A helper with slots stays a call in a loop (#6921), as does one with a `switch`, which has a slot of its own.
- A string is not a typed array: `text.charCodeAt(pos)` of a module variable whose type is not proven takes 69 operations, and such a
  `peek` stays a call.

## Tests

- `tests/issue-8888-inline-nested-calls.test.ts` ("#9138"): callees that took in their own calls in both orders of the source, without a
  result, too large with their copies but not without, with a slot that a copy brought, with jumps, a `switch`, a string built in place, and
  5,000 functions that call one another in turn. The limits of 10 and 16 operations and of 20 calls are tested at their borders, with
  calls and operations of the runtime in the callee, and with a loop beside the call.
- `tests/issue-8351-structured-inline.test.ts`: a profile does not select a callee with a loop.
- The programs of that file run on both backends against the JS engine.

## Review

A review with fresh eyes ran about 3,200 random functions and 22 programs written against the change on both backends: no wrong answer. What
it found and what came of it:

- Helpers with loops were copied to every call and only grew the module. They now follow the rules for the larger copies.
- The limit of 20 calls was explained by the optimizer's stack, which it does not protect. The reason above is the measured one.
- The recursion depth was better than it is, since it was measured after the engine had optimized the function. Both are stated now.
- The example was a string, which gains nothing. It is a typed array now, and the limits name the string.
- Copies that a profile selects would have included loops, without a test. They do not any more.
- The same body was looked at twice, one walk looked for calls again, and three comments were not exact. All are changed.
- 14 of its deliberate mistakes went unnoticed by the tests. The tests for them came in, and 28 other mistakes are all noticed.
