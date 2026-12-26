---
id: 9360
title: "Calls of inner functions go through the dispatcher"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9173, 9296]
loc-budget-allow:
  # 2026-12-25: +23, one more form of call beside the others of `lowerCall`; the proof is in its own module.
  - src/ir/from-ast.ts
  # 2026-12-25: +6, the direct target of a closure call.
  - src/ir/builder.ts
  # 2026-12-25: +2, the field it stands in.
  - src/ir/core/nodes.ts
  # 2026-12-25: the names a function's `var`s and block functions store into.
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
- `closure.call` gets an optional `target`: the lowering then calls that function with the closure as its environment.
  Both backends share this lowering.

Structure: no second call instruction and no second lowering. `readsOwnCall`, which `known-closures.ts` had for itself,
moves to `src/shared/body-references-own-this.ts` and serves both.

Acceptance: programs with defaults, missing and extra arguments, recursion, rewritten and redeclared names, calls before
the declaration, generators and exceptions answer as in the JS engine on both backends (`tests/issue-9360-*.test.ts`).
The call contains no dispatcher.

## Result

The pure call takes 4.9 instead of 7.5 ns, the one that writes a captured variable 9.5 instead of 11.7 (same machine
and program). What is left is the boxing of numbers and booleans in arguments and results.

Found by the tests: a `var` of a function's name has its own symbol in the checker although it writes the same binding,
so `var f = …; function f() {}` needs a check of its own (`declaresVarNamed`).

`namedFunction` (`src/ir/core/nodes.ts`) answers which function an instruction names. It replaces the same expression in
nine places, among them the checks of a program's references, which now see the target of a closure call as well.

TypeScript 5.9.3, scan, parse and bind of seven inputs, 2026-12-26, with every other open speed change (#9445, #9525, #9590,
#9593, #9597, #9614), five processes per build in turns, median of the summed best times: 848 ms without this change, 735 ms
with it.

## Review

A reviewer with fresh context compared about 170 programs with Node on both backends and found no wrong answer that this
change causes. Fixed from the notes: the checks that skipped the new target, a second copy of the closure call in
`from-ast.ts`, the test of a function's own call written twice, a needless lookup, and two comments.
