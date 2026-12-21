---
id: 8336
title: "Prepared IR path: public class fields — instance fields in the constructor unit, static fields at the definition"
status: done
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: class-fields
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 8159, 8167]
related: [7446, 7488, 7961]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-21 (#8336): +30 lines. The seams only from-ast owns: the base constructor's entry and the `super(…)`
  # return each call `emitConstructorFields` (one statement each), `classValueHost` gains the field initializer's
  # lowering, and `lowerNamedDefinition` replaces the object literal's three-way NamedEvaluation chain so a field
  # initializer shares it (it calls `lowerClosureExpression` and `lowerExpr`, which live here). The field logic is in
  # classes/class-fields.ts, the `this` helpers in functions/this-binding.ts.
  - src/ir/identity.ts
  # 2026-12-21 (#8336): +20 lines. The `classFieldUnits` inventory option (7 of them its doc comment): an
  # initializer-less instance field makes the implicit constructor a unit, and module-init keeps its
  # static-initialization refusal for a static block only. The class walk is `processClass`'s.
  - src/ir/prepared-program/program-source.ts
  # 2026-12-21 (#8336): +1 line, the `classFieldUnits` option next to its `nestedClassMemberUnits` sibling.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-21 (#8336): +3 lines, the base constructor's entry seam above (one guarded call and its comment).
---

# #8336 — public class fields on the Prepared path

## Problem (measured)

On the standalone Prepared path a class with any field is refused at select ("has a field"), and a top-level class
with a static field initializer is refused by `<module-init>` (`static-class-initialization`).

Cluster: the ES2022 files that do not pass on the IR path, 4,765 files (official run on main 16b7a835, 2026-12-21).
Of them **475** use public fields only (no private name, no async method, no static block, no top-level await, not a
negative test; `language/{statements,expressions}/class/elements` and a few siblings). All 475 are non-passing by
the cluster's definition.

## Implementation Plan

Public instance and static fields. Refused by name: a private name, an auto-accessor, an instance field's computed
key (next slice: the key is evaluated at the definition and read under `new`), a `super` property or a direct `eval`
in an initializer, a derived constructor with more than one `super(…)` site, and a static block.

1. **Inventory** (`identity.ts`, option `classFieldUnits`, set where the lane makes function objects): a class with an
   instance field and no `constructor` has its implicit constructor as a terminal unit (it was one only with an
   initializer); `<module-init>` no longer owns a refusal for static field initializers, only for a static block.
2. **Instance fields** (`classes/class-fields.ts`, `emitInstanceFields`): InitializeInstanceElements runs in the
   class's constructor unit — at the entry of a base constructor, before a parameter is bound (§10.2.2 step 6), and
   where `super(…)` returns in a derived one (§13.3.7.1 step 12). An implicit constructor is lowered from a synthetic
   empty `constructor` (`shared/class-field-syntax.ts`); its contract leads with the object (`leadingInstance`), which
   the class's trampoline passes: the receiver, or the answer of a derived class's `super(...args)`.
3. **Static fields** (`class-values.ts` `emitClassValue`): the key is evaluated in element order, the definitions run
   after every method and accessor (§15.7.14 step 31) with the class as `this`, after the class's binding home is
   initialized (the one home is the inner name binding too).
4. **Definition**: a field is CreateDataPropertyOrThrow through the realm's `js.object.define-data` /
   `descriptor-define`, the same `defineElement` methods use (now parametrized by enumerability). An initializer is
   lowered in the defining unit with `this` rebound (`withThisValue`), NamedEvaluation through the shared
   `lowerNamedDefinition` the object literal uses.
5. **Unit code**: the front-end scans that walk "a unit's code" (`prepare-number-conversion`,
   `prepare-ordinary-object-access`, `prepare-object-create`, `source-dynamic-contracts`) take the constructor unit's
   field initializers through one `unitCodeRoots`, replacing four copies of the script-or-function normalization;
   direct calls in an initializer are planned under the constructor unit (`program-source-direct-calls.ts`).
6. **Select** (`prepared-class-refusals.ts`): `fieldRefusal` names what stays refused; a class of instance fields that
   nothing reads still defines nothing (as before), and neither does an initializer-less private static field.

Acceptance: the 475-file universe gains passes, 0 lost in the cluster and in the class-related passing files;
`scripts/prepared-byte-identity.mts` unchanged; Node-agreement and refusal pins in
`tests/issue-8336-ir-class-fields.test.ts`. Code quality: no new IR instruction kind, no new realm contract, no host
import; one module per concern (syntax in `shared/class-field-syntax.ts`, emission in `classes/class-fields.ts`);
the named-definition and unit-root duplicates are folded, not copied.

## Result

Measured 2026-12-21, base f7a235c5be vs this branch, `scripts/ir-census/prepared-census.mts --harness real`:

| Run | Base pass | Branch pass | Won | Lost |
| --- | --- | --- | --- | --- |
| ES2022 non-passing cluster (4,765 files; 9 negative tests skipped) | 5 | 212 | 207 | 0 |
| of them the public-field universe (475 files) | 0 | 205 | 205 | 0 |
| Guard: every passing file with `class` in its path and every 40th other passing file (3,876 files; 1,412 negative tests skipped) | 2,464 | 2,464 | 0 | 0 |

The five base passes are TypedArray `at` and top-level-await files that already pass on the base commit (the
cluster list is from the older official run). The two wins outside the universe are syntax tests of a class nothing
reads. `scripts/prepared-byte-identity.mts`: 805 rows, identical on base and branch.

Confirmation with the official runner (`TEST262_COMPILER_PATH=ir TEST262_TARGET=standalone
scripts/run-test262-vitest.sh`, 2026-12-21) over the 212 census passes and the 3,876 guard files: 4,078 of 4,088
pass in the loaded first run, 8 of the other 10 (10 s compile timeouts) pass when run alone. The two left are not
class files: one TypedArray `at` timeout and the top-level-await script file, which the runner counts as a compile
error. All 207 wins and all 3,876 guard files pass.

What still blocks the 475 (census, this branch): 171 an instance field's computed key (next slice, #8356), 45 a
direct `eval` in an initializer, 27 a `const f = function () {}` binding read from another unit or module-init chunk
(not class code: `const f = function () {}; function g() { return f; }` fails on the base commit too), 8 a class
statement inside a function (its unit aborts at run time, as on the base), 3 a field defined on a Proxy (the realm
define does not reach the `defineProperty` trap), and single causes: `super` in an initializer, indirect `eval`, `in`
over a module binding inside an initializer, a string element access after ASI.

`tests/issue-7488-…` (9 cases) and `tests/issue-7500-…` (1 case) fail on the base commit as well: they pin refusals
#8159 and #8167 removed.
