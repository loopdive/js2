---
id: 9173
title: "Calls of functions held in variables, where every callee is known"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9065, 9091, 9127]
loc-budget-allow:
  # 2026-12-24: +6, the callable of a known call; its two siblings share the emission now.
  - src/ir/builder.ts
  # 2026-12-24: +4, one field each on the coercion and on the closure.
  - src/ir/core/nodes.ts
  # 2026-12-24: +4, the known call beside the other forms of `lowerCall`; the argument step two call forms had is one.
  - src/ir/from-ast.ts
---
# #9173 — Calls of functions held in variables, where every callee is known

## Problem

`const add = (k) => (x) => (x + k) % m; … f = compose(f, add(i)); a = f(a)`: a call of a function that a variable, a
parameter or a property holds went through the dispatcher. It boxed every argument and result, published `this` and the
argument count, and found the function by its type. That took about 40 ns per call (2026-12-24), where the call itself
is a few.

The object flow (`src/ir/analysis/object-flow/`) already follows each function literal to the places that
call it.

## Implementation Plan

- `Functions` in the object flow keeps which code calls each function (`callersOf`).
- `src/ir/functions/known-closures.ts` groups function literals with their calls. A literal is in a group if every caller
  is a plain call `f(…)` with as many arguments as it has parameters, and every value such a call can reach is again such
  a literal. A literal that uses `this`, `arguments`, `super`, `new.target` or `eval`, is async or a generator, has a
  name, or a parameter with a default, a pattern or a rest, is in none. So are those a built-in calls.
- A parameter or result that is a number in every function of the group is declared as one, by the way #9065 declares
  those of function declarations. `src/shared/known-closures.ts` holds the group's form for each literal and call.
- `lowerCall` calls through the closure's own type with that form (`lowerClosureCall`, which exists). The dispatcher
  leaves these functions out.

Structure: the proof is one module beside `number-parameters.ts`; no second closure call, no second declaration of proven
types. The step that brings an argument into its parameter's carrier, which direct and closure calls each had, is one
function (`argumentInCarrier`).

- The whole form is declared, `any` included: else the checker gives a variable of several functions the type of the
  first one's body.
- A call through an array element stays as it is: the element may be missing, and the call must then throw.

Acceptance: programs in which a function also reaches a built-in, a call with other arguments, `new`, `bind`, a missing
value or code outside the module answer as in the JS engine on both backends.

## Result

Building and calling chains of closures (8,000 rounds, WasmGC, 4-core cloud machine, 2026-12-24): 715 to 250 ms. The
module shrinks from 46 to 23 KB, since it needs no dispatcher; it compiles in about half the time. A program without such
a function costs up to 5 % more to compile, for the object flow now runs in every program without dynamic scope.

A generator declaration that returns a number was refused where nothing in it was dynamic. Known calls made that common,
so it has the dynamic contract like the others: the call answers the generator object, whatever the body returns.

Programs whose functions are not all known keep their bytes: the first 400 programs of
`scripts/prepared-byte-identity.mts` are identical.

## Review

A reviewer with fresh context compared about 160 programs with Node. Fixed:

- a declared function that returned a known call's `any` result took it for the number the first function gives (`NaN`
  for `"1s"`): the form is now declared in full;
- a call with `yield`, `await` or a branch in an argument was refused: the callee is converted after the arguments;
- `super(…)` counted as a plain call;
- cubic compile time for many functions at many calls: each call is resolved once (400 of each: 31.5 to 6.9 s, before
  this change 7.4 s);
- shared predicates (`onlyHolds`, `takesConstantType`), one walk of a body, no casts, and a test that fails if the
  dispatcher comes back.

Afterwards the reviewer's programs and about 580 random ones answer as in Node on both backends, or are refused as before.
