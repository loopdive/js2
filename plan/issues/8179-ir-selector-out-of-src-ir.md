---
id: 8179
title: "IR path: the legacy selector leaves src/ir for src/legacy/ir-bridge (move, slice b)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: ir, codegen, ci
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8178]
related: [3113, 4601, 7942]
loc-budget-allow:
  # 2026-12-19 (#8179): the three files below are src/ir/select.ts (14,517 lines on main, 13,690 here),
  # src/ir/backend/linear-integration.ts (2,357 → 2,364) and src/ir/select-identity.ts (1,655 → 1,657) moved, not new
  # code. The gate compares paths without rename detection. The few added lines are import statements the formatter
  # re-wraps because the relative paths got longer.
  - src/legacy/ir-bridge/selection/select.ts
  - src/legacy/ir-bridge/linear-integration.ts
  - src/legacy/ir-bridge/selection/select-identity.ts
  # 2026-12-19 (#8178, restated because this change-set contains #8178 until it lands): moved file and one re-wrap.
  - src/legacy/ir-bridge/integration.ts
  - src/codegen/ir-prepared-free-functions.ts
func-budget-allow:
  # 2026-12-19 (#8179): the eleven functions below moved with their files, bodies unchanged.
  - src/legacy/ir-bridge/selection/select.ts::isPhase1Expr
  - src/legacy/ir-bridge/selection/select.ts::dynamicUsesAreMoveOnly
  - src/legacy/ir-bridge/selection/select.ts::scanExprInner
  - src/legacy/ir-bridge/selection/select.ts::planIrCompilation
  - src/legacy/ir-bridge/selection/select.ts::isPhase1StatementListInScope
  - src/legacy/ir-bridge/selection/select.ts::whyNotIrClaimable
  - src/legacy/ir-bridge/selection/select-identity.ts::planIrCompilationByIdentity
  - src/legacy/ir-bridge/selection/select-planned-closure-operands.ts::plannedClosureOperandRefusal
  - src/legacy/ir-bridge/linear-integration.ts::compileLinearIrFunctions
  - src/legacy/ir-bridge/linear-integration.ts::makeLinearIrResolver
  - src/legacy/ir-bridge/type-evidence.ts::buildIrRecursiveTypeEvidence
  # 2026-12-19 (#8178, restated): moved with src/ir/integration.ts, bodies unchanged.
  - src/legacy/ir-bridge/integration.ts::compileIrPathFunctions
  - src/legacy/ir-bridge/integration.ts::preregisterDynamicSupport
  - src/legacy/ir-bridge/integration.ts::makeDynamicLowering
  - src/legacy/ir-bridge/integration.ts::makeFromAstResolver
  - src/legacy/ir-bridge/integration.ts::makeResolver
  - src/legacy/ir-bridge/integration.ts::resolveAndObserveCallableProvider
import-cycles-allow:
  - codegen->legacy: 19 # 2026-12-19 (#8179): 11 from #8178 plus the 8 codegen imports of the selector, which were codegen->ir edges before
  - legacy->codegen: 78 # 2026-12-19 (#8178, restated): the ir->codegen edges of the moved bridge files
  - codegen-linear->legacy: 1 # 2026-12-19 (#8179): codegen-linear/index.ts calls the Linear glue, the old codegen-linear->ir edge under its real name
  - legacy->codegen-linear: 4 # 2026-12-19 (#8179): the Linear glue's four imports of codegen-linear, ir->codegen-linear edges before
---

# #8179 — the legacy selector leaves `src/ir`

Child 2 (slice b) of [#8177](./8177-ir-path-modularization.md). Builds on
[#8178](./8178-ir-bridge-out-of-src-ir.md) (branch `claude/ir-bridge-out-of-ir`).

## Problem

After #8178, `src/ir` still holds the selector: `select.ts` (14.5k lines) and the files around it decide, per function,
whether the ordinary pipeline hands a unit to the IR or leaves it to the legacy compiler ("refuse at select"). The
Prepared whole-program path never runs the selector (`planIrCompilation` is not called there), but it imported
`select.ts` for a handful of small TS-AST helpers that happened to live in it, so the whole selector sat inside the
Prepared import closure.

Measured on the #8178 branch (d9d9dc1d, 2026-12-19, value-import graph from the two Prepared entry modules
`src/compiler/ir-program-driver.ts` and `ir-program-presentation.ts`): cutting `select.ts` out of the closure removes
17 files / 17.0k lines from it. What the remaining closure took from the selector files:

| From | Names | Users in the closure |
| --- | --- | --- |
| `select.ts` | `mixedPrimitiveConditionalArms`, `expressionStatementMutatesAtTopLevel`, `peelAssignmentChain`, `irClosureSignatureFromFunctionTypeNode`, `admittedOpenCarrierHome`, `admittedOwnPropertyCallMethod` | `from-ast.ts` |
| `select.ts` | `functionBodyAlwaysTerminates`, `irFunctionBodyReturnsValue`, `referencesSuper` | `propagate.ts`, `class-values.ts`, `source-dynamic-contracts.ts` |
| `select.ts` | types `IrSelectionOptions`, `IrStructuralSelectorAccessorAbiEvidence` | `module-bindings.ts`, `wrapper-construction.ts`, `class-accessor-safety.ts` |
| `select-expression-structure.ts` | `effectiveIrParamTypeNode`, `effectiveIrReturnTypeNode`, `expressionIsDefinitelyBoolean` | `from-ast.ts`, `module-bindings.ts` |
| `select-planned-closure-operands.ts` | `moduleDeclares` | `module-bindings.ts`, script-var modules |
| `fnctor-field-writes.ts` | `literalFieldName` | object and source-dynamic modules |
| `array-methods/selection.ts` | `makeIrArrayElementFamilyClassifier`, `IrArrayElementFamily` | `module-bindings.ts` |
| `with-environment.ts` | `isAssignmentOperatorKind` | `lowering/object-environment.ts` |
| `async-selection.ts`, `type-evidence.ts` | option types `IrAsyncSelectionOptions`, `RecursiveTypeEvidence` | `selection-options.ts` |

## Implementation Plan

Two steps, each mechanical and verified by byte identity.

**1. Extract what both pipelines use (declarations moved verbatim, no body edited).** New modules in `src/ir`, one
concern each:

- `function-body-shape.ts`: does a body always terminate, does it return a value, does it reference `super`.
- `mixed-primitive-conditional.ts`: the bounded `cond ? number : string` arm classifier.
- `assignment-statement-shape.ts`: assignment-chain peeling, top-level mutation test, assignment-operator test.
- `closure-signature-from-type-node.ts`: closure signature from a function type node.
- `effective-type-annotations.ts`: the parameter/return annotation a function effectively has (TS or JSDoc).
- `definitely-boolean-expression.ts`, `module-declares.ts`, `literal-field-name.ts`: three small predicates.
- `array-methods/element-family.ts`: the array element family classifier.
- `selection-options.ts`: the option types both pipelines pass around (`IrSelectionOptions` and the types of its
  fields).
- `selection-admissions.ts`: the two per-node admission tables the selector writes and lowering reads
  (`admittedOpenCarrierValues`, `admittedOwnPropertyCalls`) with their read functions. The selector imports the tables
  to write them; the state is module-level as before, only its home changed.

Reuse and duplicates removed:

- `select.ts`'s private `unwrapPhase1Parens` and five other private paren-unwrapping copies outside the frozen legacy
  compiler (`ir/ambient-typeof.ts`, `ir/module-bindings.ts`, `shared/constant-condition.ts` and two selector files) are
  replaced by the existing shared `stripParens` (`src/shared/binding-writes.ts`). The seven copies under `src/codegen`
  stay (frozen path).
- `select.ts`'s private `unwrapProjectionExpression` had the same body as the shared `skipTransparentExpressions` and is
  deleted; its uses call the shared one.
- `from-ast.ts` had a private `thenArmTerminates` that the selector's copy had to mirror "exactly". Both now import the
  one in `function-body-shape.ts`.
- `IrSelectionOptions.resolveProgramCallableUse` was added to the interface by a `declare module` augmentation in
  `program-callable-selection.ts`. With that file in `src/legacy`, the field is declared in `selection-options.ts`
  directly, so the shape of a `src/ir` type does not depend on a legacy file.

**2. Move the selector (git mv, only import specifiers change).** 22 files:

- to `src/legacy/ir-bridge/selection/`: `select.ts`, `select-identity.ts`, `select-closure-literal.ts`,
  `select-expression-structure.ts`, `select-object-statics.ts`, `select-planned-closure-operands.ts`,
  `select-string-uses.ts`, `select-vector-slots.ts`, `async-selection.ts`, `class-field-call-planning.ts`,
  `closure-signature-flow.ts`, `legacy-caller-policy.ts`, `program-callable-selection.ts`, `realm-keys.ts`,
  `with-environment.ts`, `array-methods/selection.ts` (as `array-methods-selection.ts`),
  `static-predicates/selection.ts` (as `static-predicates-selection.ts`): the selector and what only it calls;
- to `src/legacy/ir-bridge/`: `fnctor-field-writes.ts` (next to the `fnctor-*` files that call it), `type-evidence.ts`,
  `string-support.ts`, `passes/tagged-union-types.ts`, and
  `backend/linear-integration.ts`. The Linear glue is the Linear target's counterpart of `integration.ts`: it runs the
  selector and feeds IR bodies into `codegen-linear`'s context. It has to move with the selector, because `src/ir` may
  not import `src/legacy` (layering gate, baseline 0).

`src/ir/index.ts` stops re-exporting `select.js` and `select-identity.js`; the nine test files that took selector names
from the barrel import them from the selector directly.

Rule for what moves: a file moves when the Prepared closure does not contain it and no file that stays in `src/ir`
imports it, also not as a type.

### Not in this slice

- Files that stay because Prepared code imports their types: `native-buffer-surface.ts`, `native-buffer-operands.ts`,
  `class-instance-initializers.ts`, `fnctor-argument-projection.ts`, `runtime-eval-boundary-plan.ts`, `js-tag.ts`,
  `prepared-component-dependencies.ts` with `capability-abi-validation.ts`, `prepared-instruction-support.ts`,
  `program/abi-lookup.ts`, `program/function-value-dependency.ts`. Each needs its type split out first.
- `semantic-declaration-snapshot.ts` (imported by `src/checker`) and `standalone-route-manifest.ts` (imported by
  `src/compiler`): moving them would make `checker` and `compiler` import `src/legacy`.
- `host-date.ts`, `host-extern.ts`, `dom-*.ts`: DOM on Prepared (#8053) is building on them.
- What only the Linear glue reaches (`backend/linear-ir-coverage.ts`, `backend/frozen-body-consumer.ts`,
  `frozen-body-batch.ts`, `analysis/linear-memory-plan.ts`, `analysis/linear-string-runtime.ts`,
  `analysis/stack-alloc.ts`): Linear backend code, it does not depend on the selector.

### Acceptance criteria

- Correctness: both pipelines emit the same bytes as main for the proving corpus (805 programs on the Prepared front
  door, the same 805 plus 4 benchmark suites on the ordinary pipeline); every touched test file has the same per-case
  verdicts as on main.
- Structure: `check:prepared-closure` passes and the closure contains no selector file; `check-ir-layering` stays at 0;
  no declaration body differs from main except for the helper replacements listed under "Reuse and duplicates removed"
  and the `export` keyword on four helpers the selector now imports.
- Quality: every new module holds one concern and is used by Prepared-path code; no new duplicate.

## Result

(filled in below after verification)
