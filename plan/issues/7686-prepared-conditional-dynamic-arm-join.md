---
id: 7686
title: "Prepared IR path: a conditional whose arm lowers dynamic joins on the carrier"
status: done
completed: 2026-12-02
sprint: current
created: 2026-12-02
updated: 2026-12-02
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7684, 7354]
loc-budget-allow:
  # 2026-12-02: +12, the carrier-join dispatch at the one call site every conditional shares
  # (lowerConditionalBranches); the join logic itself lives in conditional-carrier-join.ts.
  - src/ir/from-ast.ts
---

# #7686 — Prepared IR path: a conditional whose arm lowers dynamic joins on the carrier

Part of [#7684](./7684-acorn-prepared-ir-path.md) (acorn on the IR path only), milestone M1 (acorn in script form
plus a driver, standalone).

## Problem

On the Prepared path a conditional `c ? a : b` refuses with `operand-coercion-unsupported` "ternary branches have
different types (X vs dynamic)" when one arm lowers to the dynamic carrier and the other to a typed value (f64,
string, a tagged dynamic). The Prepared dynamic lane already joins two primitive arms of different kinds on the
carrier (`lowerCarrierConditional`, #7354 L0b), but only when the checker names both arms primitive families
(`laneMixedConditional`). An arm whose value is dynamic (a checker `any`, a union, or an operation from-ast lowers
dynamic although the checker types it, like `reserved + " "` with a dynamic `reserved`) falls through to the typed
join, which refuses.

Measured (lead census, origin/main e773924b8e, 2026-12-02; acorn 8.16.0 in script form, standalone, Prepared path,
first failure per closure body): 17 of 49 failing bodies stop here. Examples:

- `keywords$1[options.ecmaVersion >= 6 ? 6 : options.sourceType === "module" ? "5module" : 5]` (number vs a
  `"5module" | 5` union);
- `(reserved ? reserved + " " : "")` (the then-arm lowers dynamic, the checker types it string).

A local prototype that took the carrier join for a checker `any` arm removed 11 of 17; adding union arms removed
14; the remaining 3 are arms the checker types but from-ast lowers dynamic. So the decision must be made on the
LOWERED arm types, not the checker.

## Implementation Plan

Target module: `src/ir/from-ast.ts`, `lowerConditionalBranches` (the one helper every conditional lowering shares),
or a small helper next to it.

1. After both arms are lowered into their buffers, on the Prepared dynamic lane only
   (`functionObjects.onPreparedDynamicLane(cx.resolver)`): when the two lowered arm types differ and at least one is
   the dynamic carrier (bare or tagged), the result type is the bare carrier and each arm that is not already the
   bare carrier is converted into it INSIDE ITS OWN ARM BUFFER (append the conversion to that arm's buffer with
   `collectBodyInstrs`), so only the selected arm converts (#1820 short-circuit rule).
2. The conversion reuses `boxConcreteToDynamic` (the existing typed-to-carrier box every carrier join uses). A typed
   arm it cannot box (no family) keeps today's refusal, by name, unchanged.
3. Nothing changes off the Prepared dynamic lane, and nothing changes for arms whose types already agree: the
   ordinary pipeline, gc and standalone legacy bytes stay identical.

Reuse: `boxConcreteToDynamic`, `lowerConditionalBranches`, `onPreparedDynamicLane`. No new lowering family.
Duplicate removed: none added; check whether `lowerCarrierConditional`'s per-arm box becomes a special case of the
new join (if so, fold it in this PR). Done: it was the same box and the same refusal, so `lowerConditionalBranches`
now boxes every arm of a carrier join (any join whose result is the carrier), and `lowerCarrierConditional` only
lowers its arms.

Code-quality criterion: one join rule in `lowerConditionalBranches`, no per-shape branches, no checker-type
predicate; the function stays within its budget.

## Acceptance

- New test (`tests/issue-7686-*.test.ts`), Prepared path, standalone: `c ? dyn : 1`, `c ? "s" : dyn`,
  `c ? dyn + " " : ""` (dynamic-lowered arm the checker types string), a tagged-dynamic arm against a bare one, and
  only the selected arm runs (a throwing unselected arm). Each answer equals node's.
- Byte identity off the lane: the ordinary pipeline's playground and test262 samples and the prepared-bytes gate
  unchanged.
- Acorn census (script form): the "ternary branches have different types" first-failures drop from 17 to 0, and no
  new wall kind appears in their bodies that is a regression.
- No test262 standalone Prepared-path row flips pass→fail.
