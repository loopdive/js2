---
id: 9360
title: "Calls of inner functions go through the dispatcher"
status: done
created: 2026-12-25
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9173, 9296]
loc-budget-allow:
  # 2026-12-27: +13, one more form of call beside the others of `lowerCall`; the proof is in its own module.
  - src/ir/from-ast.ts
  # 2026-12-27: +12, the question about a function declaration beside the one about variables.
  - src/ir/analysis/ast-scope.ts
---
# #9360 — Calls of inner functions go through the dispatcher

## Problem

The TypeScript compiler is a few functions with thousands of functions inside them (`createTypeChecker`, `Parser`,
`createScanner`). A call `f(…)` of a function declared in another function went through `__call_fn_method_N`: it
published `this` and the argument count and found the code by the closure's type. Issue 9173 calls function literals
directly if every one of their callers is known. That does not hold for a function that is also used as a value.

Measured 2026-12-25, 4-core cloud machine, Node 22, a call in a loop: 7.5 ns for a pure inner function, 11.7 ns for one
that writes a captured variable. Node needs 0.7 and 1.3.

## Implementation Plan

- `src/ir/functions/constant-callees.ts` (new, beside `known-closures.ts`): `constantCallee(call)` answers the one
  function a call can reach, from the syntax of the binding alone. The binding is a function declared directly in the
  body of another function, or a local `const` that holds a function literal, and nothing else stores into it.
- The function keeps the all-dynamic form that every other caller expects, so it may be used as a value too.
- A function that reads `this`, `arguments`, `super` or `new.target`, has a rest parameter, or is async or a generator
  is left to the dispatcher.
- The call becomes an ordinary `call` of the function's code, with the closure as its first argument, as
  `inline-callbacks.ts` already does it. So every pass for direct calls applies: copies of small functions into their
  callers, versions for guessed types, effects across calls. Both backends share it.

Structure: no new instruction, no new operand and no new lowering. `readsOwnCall` and `ignoresItsCall` serve
`known-closures.ts` as well, which had the same tests spelled out.

Acceptance: programs with defaults, missing and extra arguments, recursion, rewritten and redeclared names, calls before
the declaration, generators and exceptions answer as in the JS engine on both backends (`tests/issue-9360-*.test.ts`).
The call contains no dispatcher.

## Result

Measured 2026-12-27, 4-core cloud machine, Node 22, functions of a function that are used as values too, per call:

| call | before | now |
| --- | --- | --- |
| returns its argument | 1.5 ns | 0.7 ns |
| writes a captured variable | 4.0 ns | 3.0 ns |
| adds two numbers | 1.0 ns | 0.6 ns |

A first version (2026-12-25) gave `closure.call` an optional `target`. It never landed: no pass for direct calls saw
such a call.

Found by the tests: a `var` of a function's name has its own symbol in the checker although it writes the same binding,
so `var f = …; function f() {}` is asked of the stores that `ast-scope.ts` records by name, not of the checker.

A call in a parameter's default is left to the dispatcher: the checker finds the names of the body there, which are not
in scope.

## Review

A reviewer with fresh context compared 151 programs with Node (143 on both backends) and found no answer that this
change makes wrong. Fixed from the notes: a second walk over the stores of a function, the missing guard for a
parameter's default, literals in parentheses, and the lookup that stood in `from-ast.ts`.
