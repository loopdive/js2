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
import-cycles-allow:
  - codegen->legacy: 19 # 2026-12-19 (#8179): 11 from #8178 plus the 8 codegen imports of the selector, which were codegen->ir edges before
  - codegen-linear->legacy: 1 # 2026-12-19 (#8179): codegen-linear/index.ts calls the Linear glue, the old codegen-linear->ir edge under its real name
  - legacy->codegen-linear: 4 # 2026-12-19 (#8179): the Linear glue's four imports of codegen-linear, ir->codegen-linear edges before
---

# #8179 — the legacy selector leaves `src/ir`

Child 2 (slice b) of [#8177](./8177-ir-path-modularization.md). Builds on
[#8178](./8178-ir-bridge-out-of-src-ir.md) (merged 2026-12-19).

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

Measured 2026-12-19 on this branch against main 6608216b (the base both byte-identity runs used; main 8be6e50e only
adds the #8178 merge, which this branch already contained).

- `src/ir`: 578 files / 166.0k lines (main before #8178: 628 / 209.1k); flat files 313 → 266.
- Prepared import closure: 933 files / 253.7k lines; it contains no file of the selector. `check:prepared-closure` and
  `check-ir-layering` (0) pass.
- Byte identity, both run after the last source change: ordinary pipeline 813/813 lines identical
  (`hybrid-identity.mts`: 805 proving programs without the Prepared front door plus 4 benchmark suites on 2 targets),
  Prepared path 805/805 identical (`scripts/prepared-byte-identity.mts`: 748 bytes, 29 refused, 28 threw).
- Tests: all 133 test files this change touches, run on main 6608216b and on this branch (2,191 cases): no case that
  passes on main fails here. 12 cases differ the other way; they are the `it.fails` marks #8178 added for rows that
  were already red on main (#8117).
- Two tests needed more than a new import path, both found by that run or by the review:
  - `tests/issue-4521-legacy-caller-policy.test.ts` scans source files for the single home of the caller policy; it
    now scans `src/ir` and `src/legacy` and expects the policy in `legacy/ir-bridge/selection/`.
  - `tests/equivalence/issue-6798-misc-semantics.test.ts` injects a fault into
    `irClosureSignatureFromFunctionTypeNode` by mocking the module that exports it. That used to be `select.ts`, whose
    own internal calls a module mock does not reach. The function now has its own module that the selector imports
    too, so the mock limits the injection to calls from `resolvePositionType`, the caller the test is about.
- Gates: typecheck, lint, format, loc/func budget, import cycles, layering, coercion sites, flat-dir budget, oracle
  ratchet, dead exports, Prepared closure, js-tag seam, kind neutrality (baseline re-keyed with the gate's own
  `--update-on-decrease`: one path), IR dialect, pushraw, IR fallbacks, CLAUDE.md paths, issue integrity, orphaned
  scripts, tracked-ignored, IR adoption, standalone arms, done-status integrity, compiler-boundaries inventory.
- 12 cases in three of the touched files (`ir-scaffold`, `issue-1182`, `issue-1372-ir-destructuring-params`) fail on
  main too and blocked the pre-push hook, which runs the first 20 touched files: marked `it.fails` and listed under
  #8117, the repo convention. The other touched files keep their main-red rows untouched (213 cases, same as main).
- Not run locally: the full test262 and vitest suites (merge queue).
- Three workflows that trigger on `src/ir/**` (`landing-four-lane-backend`, `porffor-direct-ab`,
  `porffor-source-canary`) also trigger on `src/legacy/ir-bridge/**`, so an edit to the Linear glue still starts them.
- `plan/log/ir-optimization-retirement-ledger.md` names the selector at its new path (the issue-integrity gate checks
  that every owner source exists; this is what failed #8178 in the merge queue three times).

## Review

Fresh-context adversarial review on 2026-12-19 (diff against the #8178 branch plus this plan). It found no behaviour
change in compiler code and confirmed the moves and extractions are verbatim apart from the items below.

Fixed:

1. `tests/issue-4521-legacy-caller-policy.test.ts` failed 2 of 3 cases (it read `src/ir/select.ts`): updated as above.
2. The extraction tool had cut the licence line and header comment off `select.ts` (56 lines) and
   `array-methods-selection.ts` (22 lines): restored from the base; every changed file's header was compared with its
   base afterwards.
3. The shared `unwrapParens` this change first added duplicated the existing `stripParens`: removed, all users call
   `stripParens`.
4. `unwrapProjectionExpression` was still defined in `select.ts`: deleted, its uses call `skipTransparentExpressions`.
5. `thenArmTerminates` existed in `from-ast.ts` and in `function-body-shape.ts`: one definition now.
6. Two extractions were unnecessary and are reverted: `unitInKeysAreOwnOnly` and `OpenCarrierHome` stay in
   `empty-object-literal.ts`, which is byte-identical to its base again. The issue text named wrong sources for
   several helpers: corrected.
7. The `declare module` augmentation of `IrSelectionOptions` from a legacy file: replaced by a plain field.
8. Workflow path filters: extended (above).
9. `fnctor-field-writes.ts` sat in `selection/` although only `fnctor-*` bridge files import it: moved up.
10. Type-only imports in `selection-admissions.ts` and `selection-options.ts` are `import type`; stale comments in
    `codegen/context/types.ts`, `closure-signature-flow.ts`, `static-predicates/lowering.ts` and the duplicate import
    in `from-ast.ts` fixed; boundary rows for the two selection modules describe what they are.

Rebutted:

- "`definitely-boolean-expression.ts` has one user (`from-ast.ts`), fold it into its user": `from-ast.ts` is 16.9k
  lines and child 5 of the parent splits it; adding to it would go the wrong way. The quality criterion is reworded to
  what this slice needs (a Prepared-path user).
- "`selection-admissions.ts` should hide its two tables behind writer functions": that changes three write sites in
  the selector and is not a move. The tables retire with the selector.
- "`thenArmTerminates`, `tryAllPathsTerminate`, `switchAllPathsTerminate`, `primitiveClosureTypeFromTypeNode` gained
  `export`": the selector, now in another directory, calls them; the bodies are unchanged.
- "`with-environment.ts` has three codegen users besides the selector": it is the selector's planner for `with`
  targets and stays with it; the codegen users are adapters to it.

Verdict after the fixes: quality goal met for a move slice; both byte-identity runs and the 133-file test comparison
were repeated on the final tree.
