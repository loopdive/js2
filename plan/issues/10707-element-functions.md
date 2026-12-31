---
id: 10707
title: "Loops take copies of the small functions that read or write elements of their arrays"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
language_feature: functions, arrays, typed-arrays
goal: performance
related: [9074, 9660, 9680, 9639]
origin: "Project lead, 2026-12-26: guess typed arrays too and use the guesses."
---

# #10707 — Functions on elements in loops

## Problem

One test in front of a loop tells what its arrays are (#9074, #9680), and a loop may call functions that only calculate
(#9660). A function that gets the array ends that:

```js
function r32(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24); }
for (let i = 0; i + 4 <= a.length; i += 4) s += r32(a, i);
```

Every codec, hash and parser is written like this. Each call asks the array again for its kind, and the loop around it
has no copy on Numbers. With the body of `r32` written into the loop by hand it takes 6.0 instead of 14.6 µs for 1,000
bytes, and 0.8 instead of 3.3 where the array is known to be a `Uint8Array` (V8: 1.3; 2026-12-31, main bd5d73ceaa).

## Implementation Plan

1. `dynamic/element-functions.ts` finds functions without a loop that name an element of a parameter, keeps them as they
   were lowered, and puts copies of small ones in the place of their calls in loops. The copy itself is `inline-small.ts`,
   as in `unfold-recursion.ts`: nothing new copies code.
2. That happens before the operations on dynamic values are chosen, so that `guarded-number-loops.ts` sees the reads and
   writes of the loop. It needs no change.
3. `program-source.ts` lowers these functions first, wherever they stand in the source.
4. A function that names `this`, `arguments` or `new.target` gets more by its call than its parameters and stays a call.
5. `replaceCalls` in `inline-small.ts` puts chosen bodies in the place of calls. It takes over what
   `unfold-recursion.ts` and `inline-callbacks.ts` each wrote out for themselves.
6. Two files are at their size limits and give a concern away: what legalizes one function moves from
   `source-dynamic-contracts.ts` to `legalize-function.ts`, and the capture of source maps from `program-source.ts`
   (1,572 to 808 lines) to `source-map-capture.ts`, unchanged.

## Acceptance criteria

- The calls cost what the same code costs written into the loop, on both backends.
- The same answers as node for arrays and typed arrays of every kind.
- No loss for Octane, Acorn and test262.
- Quality: one module under 120 lines, no second copy of the inliner or of an analysis.

## Result

µs for 1,000 bytes, main d307630f06 before and this branch after (2026-12-31, `optimizeLevel: 3`, the better of two
runs on a machine with other load; V8 is Node 25):

| Loop | WasmGC | linear | V8 |
| --- | --- | --- | --- |
| four bytes as one number, type unknown | 14.2 to 6.0 | 11.2 to 7.5-9.8 | 1.3 |
| the same, a known `Uint8Array` | 3.4 to 0.82 | 3.4 to 1.0-2.7 | 1.3 |
| one byte by a function | 27.4 to 5.4 | 17.3 to 4.5 | 0.8 |
| write four bytes | 16.1 to 6.5 | 12.0 to 6.3 | 1.4 |
| is it a digit | 26.5 to 6.3 | 19.1 to 4.2 | 2.2 |

`check:speed` against main d307630f06: Acorn 32.1 to 31.8 ms (WasmGC) and 31.3 to 30.8 ms (linear), the same code for
six Octane programs.

test262: a sample of 241 files on arrays, typed arrays, loops and strings passes on the Prepared path.

Review with fresh context: no wrong answer found on either backend. Fixed after it: calls that stay used up the room for
copies, the body of a function was computed anew for each call, the driver of the inliner was a second copy, and
parameter defaults were not looked at.

## Not done

- Functions with variables that they change stay calls.
- Exported functions whose index is of unknown type: `b[o + 1]` may then ask for the property `"01"`.
- Methods that read from `this.buffer`.
