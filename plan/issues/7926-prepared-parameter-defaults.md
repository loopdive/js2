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
# 2026-12-08: src/ir/from-ast.ts +51. The TDZ refusal, the dynamic default and the all-dynamic signature test live
# in src/ir/parameter-defaults.ts; what stays is wiring in from-ast's own functions (lowerFunctionAstToIr's
# parameter loop and entry, liftClosureBody's mutable-parameter slot after its default, lowerClosureCall's
# `undefined` padding for the all-dynamic contract), which reads their scope, builder and source-site state and
# cannot move without the frontend split of from-ast.
loc-budget-allow:
  - src/ir/from-ast.ts
# 2026-12-08: lowerFunctionAstToIr +16: the parameter type is resolved before the shape refusal (it decides whether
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
  before a generator starts; a mutable parameter is stored after its default. `refuseUnmodelledParameterDefaults` (in `parameter-defaults.ts`) demotes a
  function whose default names its own or a later parameter (TDZ, not modelled) by name, while the function is lowered (`demoteToLegacy`).
- `lowerClosureCall` (from-ast): a call to an all-dynamic closure pads a missing argument with `undefined`
  (as `direct-call-arity` does for declarations); only a typed signature's f64 default suffix bounds the count.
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

## Adversarial review (fresh context, 2026-12-08)

No miscompile found; probes agree with Node (shadowing `var` in the body, unmapped arguments both ways,
`arguments.length` inside a default). Findings and their resolution:

1. A direct call to a local dynamic closure with a missing or `undefined` argument reached the f64 sentinel and
   failed the file. Fixed in `lowerClosureCall`; covered by `local()` in the test.
2. Destructured parameters are bound before (declarations) or after (closures) the defaults, not left to right.
   Not reachable today: a binding pattern with a default is refused, and destructuring a dynamic value is refused.
   The next slice (destructuring over dynamic values) must bind parameters in one left-to-right loop; noted there.
3. `lowerParameterDefault` had dead `scope`/`liftedName` parameters. Removed (it reads `cx`).
4. The two paths took "default, then mutable slot" differently. Both now call `lowerEntryParameterDefaults`.
5. The numeric closure-default walker also checks own/later parameter reads. Kept: it is the select-time safety of
   the typed f64 contract, which runs before lowering; the new refusal covers the dynamic contract.
6. `ArgumentsFrame.indexed.strict` meant "unmapped". Renamed to `unmapped`.
7. Plan text named the old function and "at select". Corrected.

Note: `tests/issue-7363-prepared-eval-refusal.test.ts` row "a default-valued parameter" expects the old refusal; with
this change `function f(eval = 1) { eval("1"); }` compiles and agrees with Node (a TypeError). On main 743f0d270
seven other rows of that file already fail the same way (the case compiles now); the file is left to its lane.

## Result

Local IR standalone runs, base main 5f97e0aa vs branch:

| Set | Base | Branch | Lost |
| --- | --- | --- | --- |
| 581 ES2015 files with parameter initializers | 127 | 151 | 0 |
| 1,000 random ES2015 files | 124 | 127 | 0 |

155 of the remaining files combine defaults with binding patterns (next slice: destructuring over dynamic values).
TDZ files move from compile error to refusal at select.
