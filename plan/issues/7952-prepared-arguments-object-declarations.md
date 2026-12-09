---
id: 7952
title: "arguments as an object in function declarations whose formals are unused (Prepared path)"
status: done
created: 2026-12-09
updated: 2026-12-09
completed: 2026-12-09
priority: medium
horizon: s
feasibility: medium
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7562, 7717, 7929]
---

# arguments as an object in function declarations whose formals are unused

## Problem

#7929 builds a function's own arguments object as a value (`js.object.create-arguments`) for a function
expression whose body never names its formals. A function declaration with the same body keeps the refusal
"arguments object beyond arguments.length": `function f1() { return arguments.hasOwnProperty("callee"); }`,
`function FACTORY() { fn.apply(null, arguments); }`.

Local Prepared census (standalone, honest oracle, `scripts/ir-census/prepared-census.mts --harness real`) of the 81
ES5 files that ended at that refusal in the census of 2026-12-08, rerun 2026-12-09 on main a9df2da8: 28 pass (#7929),
53 still end at the refusal. 32 of the 53 are a top-level function declaration without formals (`f1`, `testcase`,
`FACTORY`, `test2`, `f_10_6_1_gs`); the other 21 are function expressions whose body reads a formal the object is
mapped onto (§10.4.4), which is not this issue.

## Implementation Plan

Target structure: no second arguments-object builder. The one in `arguments-object.ts` stops knowing what a closure
is and takes the invocation's function object from its caller.

- `analysis/ast-scope.ts`, `materializesStableArguments`: also admits a function declaration with a body, under the
  same conditions (plain identifier formals the body never names, no direct `eval`, no `with`).
- `arguments-object.ts`: `closureArgumentsObject` becomes `entryArgumentsObject`, shared by both entries
  (`lowerFunctionAstToIr` for a top-level declaration, `liftClosureBody` for a function expression and for a
  declaration inside a function). It takes `callee`, a thunk that emits the function object, and owns the refusal of
  a use it cannot serve: `refuseArgumentsObjectUse` and the two `if (frame) … else refuse` copies at its callers go.
- `function-declaration-values.ts`:
  - `declarationsReadAsValues` lists a top-level declaration that builds its arguments object: the object's `callee`
    is the declaration's function object, which lives in its home.
  - `emitOwnDeclarationValue` reads that home in the declaration's own unit. A home an identifier writes
    (`f = other`) may hold another value, so that unit keeps a refusal by name.
- `direct-call-arity.ts`, `directCallArityPlan`: a direct call with more arguments than formals publishes the extras
  to a callee that builds its arguments object (it refused such a call before).

Quality criterion: one builder and one refusal site for the arguments object, used by both entries with the same
call shape; no declaration-specific branch inside the builder.

## Acceptance

- `tests/prepared-arguments-declarations.test.ts`: fewer, equal and more arguments than formals by a direct call;
  `callee` (sloppy value, strict accessor); calls through the function object (`call`, `apply`, `new`, a method); a
  declaration inside a function; writes and definitions; the two refusals that stay (Node agreement).
- `tests/issue-7717-prepared-computed-arguments.test.ts`: the refused shapes now name a formal.
- No pass → not-pass among the ES5 files that spell `arguments`.

## Result

