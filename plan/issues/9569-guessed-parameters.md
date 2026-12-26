---
id: 9569
title: "Guess the kinds of parameters from the body of a function, and test them once at its entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
language_feature: functions
goal: performance
related: [9513, 9476, 9048, 9114, 9381, 1167]
loc-budget-allow:
  # 2026-12-25: `js.imul` is one more operator in the two tables that list them all.
  - src/ir/core/nodes.ts
  - src/ir/passes/constant-fold.ts
origin: "Project lead, 2026-12-25: where a module cannot prove its types because the values come from outside, guess from the structure inside which types could come in, specialize for them, and fall back only where the assumption is wrong. The tests should lie as far out as possible."
---

# #9569 — Guessed parameters

## Problem

A parameter whose callers are out of sight has an unknown type. Its function
tests it at every use, also in its loops, and so does every call of itself.

Per call in ns, WasmGC in Node 25, 2026-12-25, best of 25 rounds. "By hand" is
the same program with `typeof` at the entry and two copies of the function.

| | before | by hand | V8 |
| --- | --- | --- | --- |
| `sum(1000, 3)` | 2,800 | 692 | 908 |
| `fib(20)` | 232,000 | 17,000 | 50,000 |
| words of a text of 70 characters | 544 | 174 | 144 |

## Implementation Plan

```js
function f(n) { …n… }
// becomes
function f(n) { return isNumber(n) ? box(f$guessed(unbox(n))) : f$general(n); }
```

1. `analysis/parameter-guesses.ts` counts, weighted by loops and recursion,
   which kind the body tests each parameter for. A parameter that is only handed
   on is guessed like the parameter that gets it. Eight tests are worth a version.
2. `passes/function-versions.ts` makes the three functions. A closure reads its
   captures at the entry and hands them to its versions as parameters.
3. `passes/guess-parameters.ts` sends calls whose arguments are known to have the
   kinds to the guessed version directly, so the test moves out to the caller. It
   does so after the tests in the caller are folded, because only then `n + 1` is a
   number, and again for what such a call answers. It takes every version's result
   for a number and checks that; where one is none, its callers are made again.
4. `passes/unwrap-numbers.ts` and `passes/constant-slots.ts` drop the boxes and
   the kind flags that the versions no longer need.
5. The kind analysis learns that a value of type `string` is a string.
6. `Math.imul` becomes the word operator `js.imul`, so hashes compute in i32.

Reused: the kind analysis of `prepared-value-flow.ts`, the copying of
`monomorphize.ts` (now `copy-function.ts`, one copy of it), `NewValues`,
`slotAccesses`. `specializePreparedKindTests` and the new pass share
`rewriteByPath`, which was a walk of its own before.

`prefer: "compact"` makes no versions.

## Acceptance criteria

- The three programs are as fast as the version written by hand.
- Functions called with every pair of 22 values of all kinds answer as V8 does, on
  both backends, also conversions, exceptions and their order.
- Octane and Acorn get no slower.
- Quality: one concern per module, no second copier and no second path walk.
- A chain of 80 functions that hand on their parameter compiles as fast as before.

## Result

| ns per call | before | after | V8 |
| --- | --- | --- | --- |
| `sum(1000, 3)` | 2,800 | 560 to 710 | 908 |
| `fib(20)` | 232,000 | 14,000 to 17,500 | 50,000 |
| `g(n + 1) + g(n + 2)`, 24 levels | 2,770,000 | 335,000 | |
| words of a text | 544 | 170 | 144 |
| hash with `Math.imul`, seed 7 | 647 | 148 | 101 |
| hash with `Math.imul`, seed from outside | 961 | 416 | 79 |
| greatest common divisor | 361 | 344 | 95 |

Little changes for Octane, Acorn and the npm packages: their unknown values come
from object fields and calls, not from parameters that are tested in loops.

### No regressions

Against the commit this is built on, 2026-12-25:

- Speed guard (`check:speed`), old to new: Acorn 30.0 to 30.9 ms (WasmGC) and 22.7 to 22.9 (linear), crypto 7.89,
  richards 0.073 to 0.075, deltablue 0.186 to 0.177, raytrace 0.90 to 0.91, navier-stokes 4.43 to 4.46, splay 2.15
  to 2.11: within the noise.
- uuid and papaparse answer their examples as Node does, at the same speed, 0.8 % and 0.1 % larger. semver did not
  finish compiling with wasm-opt within five minutes, with or without this change.
- 260 test262 files on the IR path (150 ES5, 110 classes, iterators, `Set`, `with`): the same verdict for each.
- 18 test files with 264 tests around these passes: no failure that the base does not have (#4113 and #5126 fail on both).

### Review

A reviewer with fresh context compared about 330 programs with V8 and found no wrong
answer. Fixed after it: a recursion on `n + 1` still tested every call (2.46 ms, now
0.33); a chain of 80 functions compiled in 10.8 s (now 3.4, base 3.7); four walks and one
emitter written a second time now use `rewriting.ts` and `intrinsicOf`; the versions are
validated as a step.

### Calls from inside (2026-12-26)

Thomas, 2026-12-26: assume that code outside calls an exported function the way the code inside does, with one test and a
way back when that is wrong. So the kinds that the calls inside show now rule out other guesses. A value that may be of
any kind shows nothing. A parameter whose length is read, but none of its text, is no text: before, a list was guessed as
one. Acorn 8.16 alone goes from 25 guessed versions to 12. Most of those removed took lists and nodes for texts.
Its module is 0.2 % smaller, and the time per parse stays within the noise (17 to 21 ms at best, six runs of each build in turn).
The same 260 test262 files give the same verdicts, run together with #9639.

## Not done

- Whole numbers are not guessed: `gcd` and the seed of the hash stay f64.
- Lookups on objects and arrays behind a parameter are not specialized.
