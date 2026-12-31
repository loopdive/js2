---
id: 9660
title: "Loops on Numbers may call functions that only calculate"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
language_feature: functions, arrays, numbers
goal: performance
related: [9074, 9050, 9569, 9639, 9680]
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

µs per loop over 1,000 elements of an array from `JSON.parse`, 2026-12-31, main at f1651b61cb with #9680, 4-core cloud
machine, Node 25, wasm-opt level 3, the best of 60 rounds: 18.9 with the call, 2.2 with the function's text in its place,
V8 1.2.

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
5. Shared, not copied: `isF64` in `value-types.ts` replaces three spellings, and `forEachInLoops` in
   `node-questions.ts` walks what loops run again.

## Acceptance criteria

- The loop above comes near the one with the function's text in its place.
- The same answers and the same conversions as node for arrays of every kind, also for functions that count their calls.
- No loss for Octane, Acorn and test262.
- Quality: one module for the rule, no second list of operators.

## Result

Same machine and method, µs per loop over 1,000 elements, 2026-12-31:

| | before | after (WasmGC) | after (linear) | V8 |
| --- | --- | --- | --- | --- |
| `clamp(a[i], 10, 90)` | 18.9 | 2.2 | 2.8 | 1.2 |
| the function's text in its place | 2.2 | 2.1 | 2.7 | 1.7 |
| `id(a[i])` | 16.7 | 1.2 | 2.0 | 0.7 |
| `dist(a[i], a[i - 1])` with `Math.sqrt` | 22.1 | 2.8 | 3.4 | 2.4 |

### Review

On 2026-12-26, before this was rebuilt on main, a reviewer with fresh context compared about 440 random and written programs with node on both backends. One was wrong: a
method of `Math` that the program replaced through another name (`var M = Math; M.abs = …`) was taken for the built-in
one inside a called function. The rule now asks what every direct call of `Math` asks (`realmMathPlan`), and the tests
have the program. Also fixed: a solver, a walk over statements and a test for `async` that existed already.

A second review on 2026-12-31 found a function that the program replaces through the global object (`globalThis.g = …`)
taken for the declared one. The rule now asks what direct calls ask (`sourceFunctionCallee`, and whether the name is read
off the global object). The tests have three ways to write it. Also folded: one predicate for what a loop calculates, and
one more spelling of `isF64`.

## Not done

- A call with more or fewer values than the function has parameters.
- Arrow functions in variables, methods, and functions that read arrays.
- A loop that calls `Math.abs` keeps asking for it where a key of the program is not known (`o[k]`): there `Math` counts
  as changeable. That costs about 20 ns per call.
