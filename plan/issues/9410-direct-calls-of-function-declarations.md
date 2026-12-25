---
id: 9410
title: "Constructors that are function declarations take and give typed values in direct calls"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9083, 9117, 9411]
assignee: "ttraenkler/claude-octane"
# 2026-12-25: hooks only: the entry of a declaration next to that of an expression, and its call.
loc-budget-allow:
  - src/ir/from-ast.ts
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
---

# Direct calls of function declarations

## Problem

#9045 gives a function a typed body for direct calls only where it is a function expression without a name. Most constructors are
declarations. In Octane's deltablue all of them are:

```js
function StayConstraint(v, str) { StayConstraint.superConstructor.call(this, v, str); }
StayConstraint.inheritsFrom(UnaryConstraint);
```

So `new StayConstraint(…)` boxed its arguments and went through `__call_fn_method_2`, and the `call` in it read
`superConstructor`, read `call`, compared it with the built-in and went through the same helper again. The facts already knew the target.

### Measured on 48e5aff1b2

deltablue takes 0.28 ms of CPU per run (minimum). Experiments on its source, minimum per run:

| Change of the source | µs |
| --- | --: |
| none | 283 to 291 |
| `X.superConstructor` replaced by the constructor's name | 279 |
| `Strength.WEAKEST` and the like in variables | 282 |
| the constants of `Direction` as numbers | 287 |
| constructors as function expressions | 239 |
| all of them | 227 |

So reads of constants on constructor functions are worth 2 %, and are not part of this.

## Implementation Plan

1. `sealed-callables.ts`: a declaration at the top of the file is typable under the rules for an expression.
2. `sealed-program.ts`: the unit of a declaration keeps its dynamic contract, which every other call relies on. Its body gets a unit
   derived from it.
3. `from-ast.ts`: `lowerSealedDeclaration` lowers the body with `liftSealedBody` and makes the unit an entry with
   `callFromEntry`, both as for an expression. The loop for the bodies apart becomes `liftBodiesApart`.
4. `steady.ts`: `this` is a silent expression, so `this.weaker(…)` in a function that always runs on one object
   (`Strength.weakestOf`) is a direct call.

- **What ends the claim** stays with the facts: a reassigned declaration, a `superConstructor` that is replaced, deleted, a getter or
  written through a computed key, another `Function.prototype.call`, a prototype that changes after the first instance.
- **Quality criterion:** one text has one body, no second way to lower one, no new module.

## Result (2026-12-25)

CPU per run in µs, wasm-opt O4, node 22.24, processes that alternate with the base (6 rounds, 5 for the others), minimum / median. The
box was shared, so the minimum says more:

| | Base | #9410 | #9410 and #9411 | V8 |
| --- | --: | --: | --: | --: |
| deltablue | 285 / 420 | 217 / 339 | 189 / 245 | 73 / 113 |
| richards | 87 / 115 | | 78 / 85 | |
| raytrace | 869 / 1111 | | 803 / 1185 | |
| navier-stokes | 6175 / 9682 | | 5959 / 7207 | |
| crypto | 11104 / 13349 | | 10940 / 12546 | |
| splay | 5193 / 7563 | | 5145 / 7459 | |

- Modules after wasm-opt: crypto 408437 to 395028 bytes, deltablue 231872 to 229060, the others within 0.7 %.
- All six run to the end and pass their own checks. Acorn as one JavaScript file is a valid module that parses a small program correctly.
- Seven of the 28 tests fail without the change, the other rows compare programs where the fact does not hold with node.

- Tried first: the unit kept its own code beside the typed body. crypto grew from 462635 to 518536 bytes without being faster.
- Strict tail calls keep their depth: 200000 calls that alternate between entries and bodies return.

## Review (2026-12-25, fresh context)

- **Fixed: an invalid module.** `function k(x, y) { y = first; return y.x + x; }` as a method: the inliner copied the slot of `y` without
  the reference type it names (`typeRef`), and the module failed to validate. Function expressions had the fault before; this change
  brought it to declarations. `inline-small.ts` keeps the type now, and both forms have a test.
- **Fixed: dead code in the entry.** The unit of a declaration put its written parameters in slots that nothing read.
- **Fixed: duplication.** The steps that lift a derived body stood in `lowerSealedDeclaration` and `liftBodiesApart`; `addSealedBody` has them.
- **Rebutted:** both size allowances are needed. Both gates fail without them; the code needs the lowering context and the private
  functions of `from-ast.ts`, and each hook in `lowerFunctionAstToIr` is one line.
- Handwritten and random programs agree with node, except where the compiler refuses or aborts. The aborts in random programs
  (properties of the global object through a sloppy `this`) are the same on the base.
