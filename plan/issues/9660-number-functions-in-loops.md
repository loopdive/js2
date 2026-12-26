---
id: 9660
title: "Loops on Numbers may call functions that only calculate"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
language_feature: functions, arrays, numbers
goal: performance
related: [9074, 9050, 9569, 9639]
origin: "Project lead, 2026-12-26: guess the types more aggressively."
---

# #9660 — Loops on Numbers that call functions

## Problem

A loop that only reads an array takes its elements as Numbers (#9074): one test in front of the loop, and the general
loop from the start where an element is none. A call ends that, since the function could change the array. So the loop
asks the array again for every element, for its kind, its length and the element's kind, although most small functions
only calculate:

```js
function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
for (let i = 0; i < a.length; i++) s += clamp(a[i], 10, 90);
```

µs per loop over 1,000 elements of an array from `JSON.parse`, 2026-12-26, 3e8a869d11, 4-core cloud machine, Node 22,
wasm-opt level 3, the best of 60 rounds: 26.0 with the call, 4.9 with the function's text in its place, V8 1.0.

## Implementation Plan

1. `dynamic/number-functions.ts` names the functions that, given Numbers, answer a Number while no one can tell that they
   ran. It works on the source, because the loop is copied before the functions it calls are lowered. What such a
   function is written in is a short list; anything else makes it another function. It may call itself and others of its
   kind.
2. `analysis/number-loops.ts` takes a call of one with Numbers for a Number and lets the loop start over behind it.
3. `program/guarded-number-loops.ts` calls it with the Numbers in their boxes and takes the answer out of its box. The
   function's guessed version (#9569) and the inliner remove both.
4. `parameter-guesses.ts` counts a function that a loop calls like one that calls itself, so that `clamp`, which has few
   tests of its own, gets a guessed version.
5. Shared, not copied: `isF64` in `value-types.ts` replaces three spellings; the arrays of every kind of the tests for
   #9074 move to `tests/helpers/array-loop-programs.ts`.

## Acceptance criteria

- The loop above comes near the one with the function's text in its place.
- The same answers and the same conversions as node for arrays of every kind, also for functions that count their calls.
- No loss for Octane, Acorn and test262.
- Quality: one module for the rule, no second list of operators.

## Result

Same machine and method, µs per loop over 1,000 elements, 2026-12-26:

| | before | after (WasmGC) | after (linear) | V8 |
| --- | --- | --- | --- | --- |
| `clamp(a[i], 10, 90)` | 26.0 | 5.2 | 4.5 | 1.0 |
| the function's text in its place | 4.9 | 5.1 | 4.3 | 1.0 |
| `id(a[i])` | 18.6 | 3.5 to 9 | 3.2 | 0.6 |
| `dist(a[i], a[i - 1])` with `Math.sqrt` | 34.3 | 4.7 | 8.8 | 2.7 |
| `frac(a[i])`, which has a loop of its own | 24.4 | 9.3 to 12.7 | 11.8 | 5.2 |

Without step 4, `clamp` takes 12 to 16.

### Review

A reviewer with fresh context compared about 440 random and written programs with node on both backends. One was wrong: a
method of `Math` that the program replaced through another name (`var M = Math; M.abs = …`) was taken for the built-in
one inside a called function. The rule now asks what every direct call of `Math` asks (`realmMathPlan`), and the tests
have the program. Also fixed: a solver, a walk over statements and a test for `async` that existed already.

## Not done

- A call with more or fewer values than the function has parameters.
- Arrow functions in variables, methods, and functions that read arrays.
- A loop that calls `Math.abs` keeps asking for it where a key of the program is not known (`o[k]`): there `Math` counts
  as changeable. That costs about 20 ns per call.
