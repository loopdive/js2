---
id: 7883
title: "Math calls with a missing or extra argument compile natively; the late-import refusal no longer names standalone"
status: in-progress
created: 2026-12-06
updated: 2026-12-06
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
# 2026-12-06: src/ir/from-ast.ts and its lowerMethodCall +2 each: the Math arm's NaN thunk and its operand list,
# the two lines that pad a missing parameter (the padding itself is the shared mathParameters). The table and its
# helpers moved out of select.ts (-90 lines there), so the IR grows by none overall.
loc-budget-allow:
  - src/ir/from-ast.ts
func-budget-allow:
  - src/ir/from-ast.ts::lowerMethodCall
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
  - The Math table moves from `select.ts` into its own `src/ir/math-method-table.ts` (classified like `select.ts`), with
    three helpers: `mathCallArgumentsFit(plan, count)`, `mathPlanIsVariadic(plan)` and `mathParameters(plan, values,
    nan)`. The two exports nothing on main used are dropped: `IR_MATH_UNARY_WHITELIST` and `mathUnaryToIrOp`.
  - `mathCallArgumentsFit` replaces the three `arguments.length === plan.arity` checks in `select.ts` (`expressionIsProvenNumber`,
    `exactNumericExponentiationOperand`, `isPhase1Expr`).
  - `src/ir/from-ast.ts`: the Math arm uses the same predicate and `mathParameters` with an f64 NaN.
  - `src/ir/realm-static-call.ts`: `realmMathPlan` takes any count. `lowerRealmMathCall` evaluates every argument,
    applies ToNumber to the parameters only, pads a missing one with NaN, and drops an extra one once evaluated.
- **Unchanged:** `min` and `max` are variadic, so they keep their rule. The realm path converts every argument; the
  ordinary path takes them with exactly two.
- **Reuses** the one Math table. Removes the three copies of the exact-arity check.
- **Diagnostic:** `refuseStandaloneObjectImport` (`src/codegen/expressions/late-imports.ts`) says "has no native
  lowering yet (#1472 Phase B)". Every native-first environment reaches it, not only standalone. Only the message
  text changes.

**Acceptance — correctness:**
- `tests/issue-7883-math-wrong-arity.test.ts`: every call compiles and is IR-claimed on the JS target and standalone,
  and answers as node does, including the evaluated extra argument.
- gc byte-diff `--corpus sample` IDENTICAL; if any sampled binary changes, stop and report.
- `scripts/prepared-byte-identity.mts` identical.
- acorn M1 and M2: 865 checks, 0 abort bodies.
- Node 25.9.0.

**Acceptance — code quality:**
- one argument-count predicate shared by the selector, the builder and the realm path;
- no new lowering arm.

## Tests the rule changes

Twelve tests pinned the exact-arity rule this issue removes. Each asserted that a call with a wrong argument count
stays unclaimed and goes to legacy:

| file | change |
|---|---|
| `tests/issue-3518-ir-math-switch-retirement.test.ts` | "keeps all 42 exact-arity misses pre-claim" becomes "claims all 42 arity misses except the variadic min and max". `min` and `max` still assert pre-claim; the other 19 methods × too few / too many assert the claim. |
| `tests/issue-51{01,05,06,10,26,33,34,35}-*.test.ts` | The "wrong arity" row is removed from each exclusion table: sign, atan, asin, acos, sinh, cosh, tanh, log10, log1p, imul, round and fround. Each of these 12 methods is among the 21 the #3518 test now asserts claimed, with both too few and too many arguments. |

On main `dc853e88`, these eight files already fail in hyperbolic (3), derived-log (2) and imul (1). They fail
identically with this change; it adds no new failure.
