---
id: 9631
title: "Math.sqrt is looked up at every call where the file stores under unknown names"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9589]
related: [8832, 9045]
---

# #9631: Math.sqrt is looked up at every call where the file stores under unknown names

## Problem

`foldsBuiltinMember` decides by names: one store such as `array[offset + 1] = x` with an unknown `offset` may write every member of
every object, so no member of `Math` folds. three.js has such stores in each `toArray`. There, `Math.sqrt(x)` boxes the number, looks
up `sqrt`, compares it with the built-in and only then takes the root.

`Vector3.length()` is `return Math.sqrt(…)`, a call in tail position of strict code. Such a function gives its result as a dynamic
value (#9045), so each length is boxed too.

Measured with #9589 on the math of three.js, one method each, 10,000 calls: `decompose`, which has four roots, takes 2.4 ms and 0.26 ms
in V8. It is more than half of the matrix round.

## Implementation Plan

- `realm/unreached-math.ts` (new): whether any code can hold the object `Math`. Only its name and the global object lead there, unlike to
  a constructor, so it is enough that the name stands before own members alone, outside of `with`, and that no code takes the global
  object. The realm must not store `Math` on that object either, for the rarer ways to it.
- `builtin-global-binding.ts`: every member of `Math` folds then, whatever the file stores. The rule stays one for the whole program.
- `function-returns.ts`: `hasTailCall` lets the caller name calls that run no function of the program; `sealed-calls.ts` gets those of
  `Math` from the rule above.
- `object-flow/objects.ts`: a read of a built-in property that code deletes can also find nothing. Found by the tests.

Not taken: the object flow as the proof that a member is unchanged. It loses a built-in that passes through a function without a row of
its own (`Object(Math).sqrt = f`), and a fold of single `Object` statics breaks `mutableObjectStatics`, which asks for the whole program.
The review of the first version found both. The review of the present rule found two gaps, a `with` object with a `Math` of its own and
programs that make realms; both are closed and tested.

Acceptance: answers as in the engine where `Math` is changed in any way; the root in `length()` is one instruction and its result an
f64; the other Octane programs and Acorn stay as fast.

## Result

three.js math (0.185.1, class declarations), ms for one warm call, Node 25.9:

|                | before (#9589) | after |  V8 |
| -------------- | -------------: | ----: | --: |
| matrix, WasmGC |            2.6 |   2.1 | 0.8 |
| vector, WasmGC |            2.8 |   2.0 | 1.6 |
| matrix, linear |            1.8 |   1.5 | 0.8 |
| vector, linear |            3.0 |   2.4 | 1.6 |

Next for matrices: each access to `elements` goes through the array's struct to its vector and tests the length and the hole, although
the array always has 16 numbers.
