---
id: 7926
title: "Prepared IR path: parameter defaults on dynamic functions (ES2015 §10.2.11 step 26)"
status: done
assignee: ttraenkler/claude-es2015-ir
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7350, 7689]
# 2026-12-08: src/ir/from-ast.ts +35. The TDZ refusal, the dynamic default and the all-dynamic signature test live
# in src/ir/parameter-defaults.ts; what stays is the wiring in the two entry paths (lowerFunctionAstToIr's parameter
# loop and entry, liftClosureBody's mutable-parameter slot after its default), which reads their local scope,
# builder and source-site state and cannot move without the frontend split of from-ast.
loc-budget-allow:
  - src/ir/from-ast.ts
# 2026-12-08: lowerFunctionAstToIr +13: the parameter type is resolved before the shape refusal (it decides whether
# a default is admitted), the list's default refusal, and the pending-default arm of the parameter loop. The entry
# loop itself is lowerEntryParameterDefaults.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
---

# #7926 — Parameter defaults on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) a function whose parameter has an
initializer and no static type was refused at three places: `sourceDynamicClosureSignature` (closures),
`directCallArityPlan` (direct calls to declarations) and `argumentElementKey` (arguments reads). Every ES2015
test262 file with `function f(a = 1)` or `(a = 1) => …` was a compile error.

Measured 2026-12-08 on main 5f97e0aa (local IR standalone sample, `tests/test262-chunk-dynamic.test.ts`):
581 ES2015 files whose source uses a parameter initializer: 127 pass.

## Implementation Plan

Target structure, all inside the existing modules:

- `src/ir/source-dynamic-contracts.ts`: `sourceDynamicClosureSignature` accepts initializers and returns
  `defaultParamStart` (the index of the first default, which is also the public `length`). No new module.
- `src/ir/parameter-defaults.ts` (new, beside `delete-lowering.ts`): `PendingParameterDefault`,
  `refuseParameterTdzReads`, `lowerDynamicParameterDefault`, `isDynamicClosureSignature`; from-ast passes its
  initializer lowering in as a callback.
- `src/ir/from-ast.ts`: the closure arm's `lowerClosureDefaultBinding` becomes `lowerParameterDefault`, shared by
  the declaration path (`lowerFunctionAstToIr`) and the closure path (`liftClosureBody`). Dynamic arm:
  `emitTagTest(raw, Undefined)` → `emitIfElseValue(initializer, raw)`. Defaults run after `this` is bound and
  before a generator starts; a mutable parameter is stored after its default. `refuseParameterTdzReads` demotes a
  function whose default names its own or a later parameter (TDZ, not modelled) by name, at select.
- `src/ir/direct-call-arity.ts`, `src/ir/analysis/ast-scope.ts`: drop the initializer refusal (rest and
  patterns stay refused).
- `src/ir/arguments-object.ts`, `src/ir/function-hoisting.ts`: a non-simple parameter list gives an unmapped
  arguments object (§10.2.11 step 22), via the existing `isSimpleParameterList`.

Reuses: `emitTagTest`, `emitIfElseValue`, `lowerDynamicStoreOperand`, `collectPatternBindingNames`,
`isSimpleParameterList`, `demoteToLegacy`. Removes no duplicate; the closure-only default helper becomes the one
shared helper.

Acceptance:

- Correctness: `tests/issue-7926-prepared-parameter-defaults.test.ts` agrees with Node for declarations,
  expressions, arrows and methods (order, `this`, earlier parameters, `length`, unmapped arguments) and refuses
  a TDZ read by name.
- No ES5 or ES2015 file loses its pass.
- Code quality: one default-lowering helper for both function forms; the new logic in its own module, no flag parameter.

## Result

Local IR standalone runs, base main 5f97e0aa vs branch:

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| 581 ES2015 files with parameter initializers | 127 | 151 | 0 |
| 1,000 random ES2015 files | 124 | 127 | 0 |

155 of the remaining files combine defaults with binding patterns (next slice: destructuring over dynamic values).
TDZ files move from compile error to refusal at select.
