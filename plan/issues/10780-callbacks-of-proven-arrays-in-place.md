---
id: 10780
title: "Callbacks that methods of proven arrays call run in place of their calls"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [8537, 9115, 9944, 10764]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 55
  reason: "2026-12-31: the way in for proven arrays to the bodies in place that number vectors already have. It adds an answer of any type, a slot of the proven type, the frame check for bodies in place and the wiring; the slot helpers that existed twice are one now."
---

# Callbacks that methods of proven arrays call run in place of their calls

## Problem

`a.reduce((s, x) => s + x, 0)` over 100 numbers of a proven array (#9115) takes 471 ns, in V8 44 ns. For each element the loop makes a
dynamic value of the element, of the index and of the total, calls the closure through its general signature, and takes the answer apart
again. The captured variables of `forEach((x) => { s += x; })` live in cells.

Number vectors (#8537) solved this: a function literal given directly to their methods takes the place of its calls, and everything that
asks what a function captures knows that it is no function of its own. Proven arrays have a proof of the same strength, but did not ask.

## Implementation Plan

- `dynamic/source-number-vectors.ts` keeps the one question `isInPlace`. It also says yes for a call that the sealed facts list as one of a
  proven array. Capture analysis, hoisting and unit planning ask it already, so they need no change.
- `lowering/in-place-callback-lowering.ts` keeps the one lowering of such a body. It gets a third kind of answer, a value of any type, for
  which the caller supplies the slot. `inPlaceFunction` is the way in.
- `classes/proven-array-callbacks.ts` asks its source for the function in place, and calls the closure where there is none.
- `SealedArrayCall.answer` has the type of what the function of `reduce` or `map` answers, so the total stays an f64 where it is a number.
- A body in place has the frame of the function around it, so the checks in `classes/sealed-locals.ts` that keep references to structs out of
  the frames of generators and async functions look there. At the top level of a script it has variables of its own, not the script's.
- `lowering/slots.ts` has the slot helper that this lowering and the array methods each had.
- Which literals qualify stays the rule of #8537 (`functions/in-place-callback.ts`).

Acceptance: same answers as the engine on both backends for every kind of body, capture and exit; `reduce` and `forEach` near V8; no second
version of the rule or of the lowering; Octane and Acorn no slower.

## Result

Nanoseconds for 100 numbers, WasmGC with wasm-opt level 3, in a program with a class (Node 25, 2026-12-31):

| call | main 62193f307c | this change | with #10764 as well | V8 |
| --- | ---: | ---: | ---: | ---: |
| `reduce((s, x) => s + x, 0)` | 471 | 58 | 58 | 43 |
| `forEach((x) => { s += x; })` | 645 | 60 | 60 | 164 to 215 |
| `map((x) => x * 2)` | 1,092 | 598 | 237 | 175 to 203 |
| `filter((x) => x > 50)` | 893 | 503 | 454 | 223 to 250 |
| `some((x) => x > 200)` | 378 | 203 | 82 | 41 |

Still called: a literal that writes a parameter, uses `this` or `arguments`, or holds a function that is not in place itself; the function of
`findIndex`, which the rule of #8537 does not list; and a function that the program passes on to a loop of its own.
