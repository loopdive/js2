---
id: 7883
title: "Math calls with a missing or extra argument, or a literal computed key, compile natively; the late-import refusal no longer names standalone"
status: done
created: 2026-12-06
updated: 2026-12-07
completed: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
task_type: bug
area: ir
parent: 7882
related: [7882, 6708, 6979, 1472, 7564, 2856]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 #7882 diagnosis (c), scoped by the lead"
# 2026-12-06: src/ir/from-ast.ts +16 (16866 -> 16882). The Math arm leaves lowerMethodCall for its own
# lowerAmbientMathCall, which serves both callee forms and is reached from the element-access call path too. It needs
# from-ast's private lowering (LowerCtx, lowerExpr, demoteToLegacy, isAmbientReceiver), the same reason #7839's arm
# stayed. The Math table and its helpers left select.ts (-122 net there).
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Math calls with a missing or extra argument compile natively

## Problem

Measured on main `dc853e88`, 2026-12-06: `Math.sin()`, `Math.pow(2)`, `Math.atan2(1)` and `Math.imul(3)` do not
compile on the JS target or on `--target standalone`. Node returns `NaN`, `NaN`, `NaN` and `0`.

The IR's Math arm takes a call only when it has exactly the method's parameter count (`IR_MATH_METHOD_TABLE`). So the
function falls to legacy codegen, which looks the method up dynamically (`__get_builtin`), and every native-first
environment refuses that lookup. Since #6708 that includes the JS environment, and #6979 removed the host-assisted
rollback. The refusal then names `--target standalone`, even on a JS target.

An extra argument (`Math.sin(0, f())`) compiled through legacy, but legacy dropped it without evaluating it, so `f()`
was never called.

## Implementation Plan

- **Module:** the IR's Math surface.
  - The Math table moves from `select.ts` into its own module, `src/ir/math-method-table.ts`, classified like
    `select.ts`. The module holds four helpers:
    - `mathCallee` recognises `Math.<m>` and `Math["<m>"]` (a string-literal key, the lead's scope);
    - `mathCallArgumentsFit` checks the argument count;
    - `mathPlanIsVariadic` names `min` and `max`;
    - `mathParameters` pads a missing argument and drops an extra one.
  - The two exports nothing on main used are dropped: `IR_MATH_UNARY_WHITELIST` and `mathUnaryToIrOp`.
  - The table has a null prototype. Under main's exact-count rule an inherited name such as `toString` had no
    `arity`, so it never matched. With any count admitted, `Math.toString()` would have reached `emitIntrinsic`;
    the first review caught this.
  - `src/ir/select.ts`: one `selectorMathCallPlan(call, scope?)` replaces the four inline copies of the ambient-Math
    check. Those copies were in `expressionIsProvenNumber`, `exactNumericExponentiationOperand`, `isPhase1Expr`
    (now before the member-call branch, so both callee forms reach it) and the call-graph walk. The last one still
    compared the count exactly.
  - `src/ir/from-ast.ts`: one `lowerAmbientMathCall` is called from `lowerMethodCall` (the dot form) and from the
    element-access call path (the computed form). It pads through `mathParameters`. `lowerMethodCall` shrinks by the
    arm.
  - `src/ir/realm-static-call.ts`: `realmMathPlan` uses `mathCallee` and takes any count. `lowerRealmMathCall`
    evaluates every argument, applies ToNumber to the parameters only, pads a missing one with NaN, and drops an
    extra one once evaluated.
- **Unchanged:** `min` and `max` are variadic, so they keep their rule. The realm path converts every argument; the
  ordinary path takes them with exactly two.
- **Out of scope:**
  - A spread argument, filed as #7890.
  - The Prepared `<module-init>` legacy pass, filed as #7884.
  - `Math["<m>"](…)` on the Prepared path. It refuses as on main ("identifier Math is not in scope"), because
    `foldsBuiltinMember` (`builtin-global-binding.ts`) folds a `Math` receiver only in a dot member and counts a
    computed one as an escape.
  - An extra argument that is not a proven number. The selector leaves such a call to legacy, which still drops the
    argument without evaluating it, as on main. The legacy path is frozen, and #7882 owns that path.
- **Diagnostic:** `refuseStandaloneObjectImport` (`src/codegen/expressions/late-imports.ts`) says "has no native
  lowering yet (#1472 Phase B)". Every native-first environment reaches it, not only standalone. Only the message
  text changes.

**Acceptance — correctness:**
- `tests/issue-7883-math-wrong-arity.test.ts`:
  - every call compiles and is IR-claimed on the JS target and standalone;
  - calls answer as node does, including the evaluated extra argument;
  - a computed literal key is claimed for every table method.
- gc byte-diff `--corpus sample` IDENTICAL; if any sampled binary changes, stop and report.
- `scripts/prepared-byte-identity.mts` identical.
- acorn M1 and M2: 865 checks, 0 abort bodies.
- Node 25.9.0.

**Acceptance — code quality:**
- one callee recogniser and one argument-count rule, shared by the selector, the builder and the realm path;
- one lowering for both callee forms.

## Tests the rule changes

These tests pinned the exact-arity rule, or the refusal of a computed key, that this issue removes. Each asserted
that such a call stays unclaimed and goes to legacy.

| file | change |
|---|---|
| `tests/issue-3518-ir-math-switch-retirement.test.ts` | "keeps all 42 exact-arity misses pre-claim" becomes "claims all 42 arity misses except the variadic min and max". `min` and `max` still assert pre-claim; the other 19 methods × too few / too many assert the claim. |
| `tests/issue-51{01,03,05,06,10,11,14,25,32,33,34,35}-*.test.ts` | The "wrong arity" row is removed from each exclusion table. Every one of these methods is among those the #3518 test now asserts claimed with too few and too many arguments. |
| `tests/issue-51{06,10,11,14,30,32,33,34,35}-*.test.ts` | The "computed" `Math["<m>"]` row is removed. `tests/issue-7883-math-wrong-arity.test.ts` asserts the computed key claimed for every table method. |
| `tests/issue-3526-*`, `tests/issue-4787-*` | Only the import moves to `math-method-table.js`. |

Two of these files already failed on main `dc853e88`, only through their computed-key rows: derived-log (2) and
hyperbolic (3). They pass now.

`tests/issue-5126-ir-math-imul.test.ts` is not touched, as the lead decided. It is red on main for its spread row, and
its wrong-arity row is now red as well. Both rows are re-baselined in #7890.

A main-versus-branch run over 24 related files (every `issue-5*-ir-math-*` file and 10 others that mention arity) left
only stale rows as new failures. They are all removed above, apart from 5126.

## Review (fresh adversarial review, 2026-12-06, on `ea08e1a4`)

**FAIL**, now fixed:
1. **Regression:** `Math.toString()` and `Math.propertyIsEnumerable(1)`, which compile on main, failed with "IR path
   failed … reading 'signature'". Table lookups saw inherited keys. Fix: the table has a null prototype, as the lead
   asked. `tests/issue-7883-math-wrong-arity.test.ts` now has rows for `Math.toString()`,
   `Math.hasOwnProperty("x")` and `Math["constructor"]()` on the JS target and standalone.
2. **The computed key on the Prepared path:** it refuses as on main, and I verified that main fails the same way. It is
   recorded as out of scope: it needs `foldsBuiltinMember` to fold a computed `Math` receiver.
3. **An unclaimed extra argument is still dropped by legacy:** recorded as out of scope, the same on main.
4. **`mathCallee` imports TypeScript inside an ir-core-destined module:** `nextBoundary` now names it.
5. **Selector condition:** a comment now says why a member call stops there.
6. **`lowerAmbientMathCall`:** the plan is read once and the host is asked once.

Confirmed correct by the review:
- ToNumber skips extra arguments.
- Evaluation order.
- `min` and `max` are unchanged for 0–3 arguments.
- A shadowed `Math`, `(Math)["x"]`, a non-literal key and an optional call are refused.
- The moved `isPhase1Expr` arm.
- Coverage for every removed test row.

## Re-review (fresh context, 2026-12-06, on `58673c63`)

**PASS WITH NITS.** The null-prototype table holds for every consumer, and no path left emits an intrinsic for an
inherited name. Fixed:
- the realm comment now says the computed key stays refused on that path;
- `selectorSupportsMathPlan` is folded into `selectorMathCallPlan`, dropping its optional-callee branch, which
  could not fire;
- the demote message is built once;
- a stale "exact-arity" comment in `intrinsic-vocabulary.ts` is corrected;
- the table type reads a name lookup as possibly `undefined`, while `.pow` stays typed;
- the size figures above are corrected;
- `tests/issue-7883-math-wrong-arity.test.ts` now also runs the calls on standalone and checks the values against
  node.

## Result (2026-12-06, on `58673c63`, main `dc853e88`)

| check | result |
|---|---|
| `scripts/prepared-byte-identity.mts` | 805 identical |
| gc byte-diff `--corpus sample` | 2,226 binaries identical; 6 rows differ only in the reworded diagnostic, all compile errors on both sides |
| acorn M1 / M2 | 865 checks, 0 abort bodies, run completed |
| Node 25.9.0 | all 18 changed test files pass |

## RV delta review (on `74b724fa`)

REQUEST_CHANGES on the `lowerCall` grant only. Fixed:
- The redundant `isElementAccessExpression` wrapper is collapsed: `lowerAmbientMathCall` already filters through
  `mathCallee`.
- The inline `Object.create(null)` arm becomes `lowerPreparedObjectCreateNull`, shaped like its siblings. Its dead
  `result === null` check goes, because the typed `emitCall` overload answers `IrValueId`.
- `lowerCall` is back within its budget, and the `func-budget-allow` grant is gone.
- The wording in `intrinsic-vocabulary.ts` is corrected.

## Merged (2026-12-06)

Merged as PR #7925 on 2026-12-06. Two refusal rows in `tests/issue-7666-math-prepared.test.ts` went stale with it and are
rewritten as a node-agreement row by #7900.
