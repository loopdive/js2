---
id: 8831
title: "Prepared IR path: `new E()` where a local `var E = function () {}` is never written again"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: new-expression
goal: ir-full-coverage
related: [7688, 8403, 8585, 8654]
---

# #8831 — `var Empty = function Empty() {}; Empty.prototype = p; new Empty()` inside a function

## Problem (measured on main 0ffa32d714)

The function that holds this is refused: "unknown class "Empty"". Often the whole program is, since the refused body
leaves no function value in a program whose other bodies call one ("js.closure.call:0 needs runtime function
materialization"). It is the core of function-bind, which call-bind, get-intrinsic, hasown and qs depend on.

`lowerNewExpression` sends a callee that is a value to `dyn.construct`, but asks only whether its binding holds the
dynamic value. A local that is written once holds the closure itself, with its own IR type, so it fell through to the
source classes, by its name. `function E() {}`, a parameter, a captured local and a local written twice all worked.

The name also decided too much: `class K {} … var K = function () {}; new K()` was looked up as the outer class.

## Implementation Plan

- `lowerNewExpression` (`from-ast.ts`): on a lane where functions are objects, any binding in scope is a value, so it
  takes the existing `dyn.construct` route. `lowerDynamicConstruct` boxes a concrete callee already, and the closure
  has its `prototype` from its creation (`emitFunctionObjectInit`). The global `undefined` (#8403) has the same
  condition, so the two share an arm. No new node, no new helper, no list of callee shapes.
- `native-invocation-requirements.ts`: a call through the dispatcher whose callee is a packed closure had to find the
  `closure.new` in the same body, or the compiler threw "invocation callee is not its selected source allocation".
  A closure that comes from elsewhere (its own name, `closure.self`, or a choice of two) is a dynamic value to the
  dispatcher, which that arm already plans. `new (E ? F : E)()` threw this on main. `packedAllocation` is the one
  reader of that shape; `callableAllocation` uses it too.

#8691 (new of a held built-in) changes what `dyn.construct` does with its callee, not which callees reach it.
It touches neither file.

Quality criterion: the condition in `lowerNewExpression` names kinds of bindings, not of values.

## Acceptance

- The object has the prototype current at that `new`, the receiver, arguments and `new.target` of any other construction.
- A local that is no constructor throws a TypeError after its arguments ran.
- A local shadows an outer class, function or built-in of its name.
- Local classes and programs without such a `new` keep their bytes.

## Result

Against node, 112 small programs, on the base and on this branch: 38 → 94 agree, none lost, no wrong answer. The other 18:
a class of a program with several sources (6, #7842), a sum over a dynamic value (4), a module without top-level code,
which installs no caller of the realm's built-ins (5: `bind`, `call`, a spread argument, `await`, a top-level function
that reads `this`), and one each: a call of a shadowed `Number`, `new E()` before `const E`, a write to a function
expression's own name. The spread argument ends in a compiler error ("reading 'vector'"), as `function E() {}` does.

Local classes (`class K {}`, `const K = class {}`, derived, inside a function) keep their bytes, and so do the 805
rows of `scripts/prepared-byte-identity.mts`.
