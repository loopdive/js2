---
id: 8524
title: "A function's result slot and typeof ignore a retyped local (GitHub issue 7077)"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: compilable
related: [7337, 8391, 8525, 8823]
loc-budget-allow:
  # 2026-12-22: each site asks the shared verdict (an import and one call), no logic of its own.
  - src/codegen/typeof-delete.ts
  - src/codegen/class-bodies.ts
  - src/codegen/expressions/call-tail-dispatch.ts
  - src/codegen/literals.ts
  - src/codegen/statements/nested-declarations.ts
  - src/legacy/ir-bridge/selection/select.ts
  - src/codegen/closures.ts
  - src/codegen/expressions/call-identifier.ts
  - src/codegen/index.ts
  - src/codegen/expressions/calls-closures.ts
  - src/codegen/expressions/calls.ts
standalone-arms-allow:
  # 2026-12-23: one WASI line. The WASI printer writes `[object]` for a dynamic value, so a
  # widened result is wrong there where the narrow slot is right. It goes when the printer can.
  - src/codegen/strict-eq-stale-type.ts
func-budget-allow:
  # 2026-12-22: the same calls, inside the function that decides the slot.
  - src/codegen/typeof-delete.ts::compileTypeofExpression
  - src/codegen/class-bodies.ts::collectClassDeclaration
  - src/legacy/ir-bridge/selection/select.ts::whyNotIrClaimable
  - src/codegen/expressions/call-tail-dispatch.ts::compileTailDispatch
  - src/codegen/index.ts::buildIrClassShapes
  - src/codegen/index.ts::planIrOverlay
  - src/codegen/literals.ts::compileObjectLiteralForStruct
  - src/codegen/statements/nested-declarations.ts::compileNestedFunctionDeclarationInScope
  - src/codegen/expressions/call-identifier.ts::compileBoundIdentifierCall
---

# A function's result slot and `typeof` ignore a retyped local

External report: https://github.com/loopdive/js2/issues/7077.

## Problem

`let y = 1; y = "one"; return y;` returns a string, while the checker infers
`number` for the function. #7337 widened the result slot of top-level function
declarations only. Measured on main bb1f46a320 (2026-12-22, standalone):

- `NaN` for the returned value of a nested function, arrow, function expression,
  inline call, object or class method, static method and getter.
- `NaN` for a union store: `y = c ? "a" : "b"`, `y = y || "d"`.
- `typeof f()` folds to `"number"`, also for a plain function declaration.

## Implementation Plan

The ordinary AST path is frozen. The user asked for this fix, which is the
specific disposition the freeze requires.

One verdict stays in `src/codegen/strict-eq-stale-type.ts`; every site asks it.

- `functionReturnsWidenedValue` takes any function form, `resultOwner` finds the
  function whose result an expression reads (call, method call).
- `primitiveResultIsRetyped` limits it to results the checker types as primitive.
  The verdict also covers an object that only grows properties, whose struct
  slot is right (Moment's `positiveMomentsDifference`).
- `resultSlotOf` is the one place that turns the verdict into a slot, for the
  body and for the reservation of a nested function called before it.
  `closureResultSlot` asks it for a call through a closure value, so that the
  call site expects the slot the closure has.
- `mixed-assignment-carrier.ts`: a union store proves a crossing when a known
  part of the union is of another domain (`jsTagsOfFact`).
- A result is widened only if every call goes through the function's own name
  (`isOnlyCalledByName`), or it is a method. A closure that is a value (a
  callback, an element, a property, a variable assigned twice) keeps the inferred
  slot: whoever calls it, or takes the array that `map` makes of its results, goes
  by the checker's signature. `bindingEscapesAsValue` moved out of
  `declarations.ts` for that question.
- A getter keeps its slot: `++a.v`, `a.v += 2` and `super.v` each call it with the
  checker's type in mind. So does a method named `toString` or by a computed key
  (`[Symbol.toPrimitive]`): a string conversion casts a dynamic result to a string,
  which traps for a number.
- On WASI no result is widened: its printer writes `[object]` for a dynamic value,
  also where the narrow slot was right.
- `typeof` folds only when the operand's static type is not stale.
- IR overlay: class descriptors describe a widened result as `dynamic`; the
  selector leaves the member's body to the ordinary path, because it has no
  override-map entry that could give it the carrier.
- The native `__typeof` result is typed as the string it is, on every target. The
  WASI printer writes `[object]` for an opaque reference.

### Acceptance criteria

- The shapes above return the value and its `typeof` on standalone.
- A program that is right on main stays right.
- Programs without a retyped returned binding compile to identical bytes, except
  for the type of a runtime `typeof`.
- No second copy of the verdict and no per-shape special case.

## Result

- `tests/issue-8524-widened-result-slots.test.ts`.
- Of 1,008 programs (playground, benchmark suites, examples, equivalence tests),
  1,006 were compared with main on 2026-12-23: 912 compile to identical bytes, 89 fail
  with the same error, and 5 differ in the type of a runtime `typeof`.
- 33 test files about `typeof` (735 tests) pass and fail in the same places as on main.

Not covered, unchanged from main: a getter; `toString` and `[Symbol.toPrimitive]`; a
function that is a value (in a property, an element, a callback, a variable assigned
twice); every widened result on WASI; a retyped object field, array element or
default parameter; an async function's retyped result; an object local later
assigned a primitive, returned from an arrow; `typeof a[0]()`, whose callee no
declaration names; `console.log(f() === null)`, which
prints `1`. #8823 lists the main ones.
