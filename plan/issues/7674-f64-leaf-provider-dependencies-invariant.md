---
id: 7674
title: "Prepared IR path: planF64Leaves throws an invariant for a leaf provider with manifest dependencies"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7666, 7566, 7895]
---

# #7674 — f64 leaf providers with `dependencies` hit an invariant

## Problem
`planF64Leaves` (`src/ir/program-f64-leaves.ts`) throws `PreparedIrProgramInvariantError` for a leaf provider whose manifest row carries `dependencies`; `acceptPreparedIrProgram` and `runIrProgramDriver` do not catch it, so it would surface as a compile exception. Such rows already exist in `src/ir/runtime/manifest.ts` (`math.cosh`, `math.expm1` and others depend on `math.exp` / `math.log`). Unreachable today (the five admitted members have no dependencies), but the first of them ported off the legacy formulas hits it. Found by the #7666 round-2 review.

## Acceptance
- A leaf provider's dependencies are planned (the dependency becomes a leaf too) or the member is refused by name — never an invariant throw.
- Settle this before porting the next `Math` members (`cosh`, `expm1`, `log1p`, …).

## Path found by #7895 (2026-12-06)

The invariant comes from `canonicalProvider` (`src/ir/program/data.ts`), which accepts no provider with
`dependencies`. #7895 met it with `math.atan2` (dependency `math.atan`): every Prepared atan2 program threw. Those
`dependencies` duplicate the library registry's `callees` (`src/stdlib/math/`), which both emission paths
already follow: `f64LeafClosure` walks `withMathCallees`, and `emitInlineMathFunctions` walks `mathLibraryClosure`.
Dropping atan2's dependency fixed it on both paths, with no other change.

So the resolution is to remove the duplicate, not to plan dependencies: a `math.*` provider whose body is in the
registry carries no `dependencies`. Each remaining row (`log10`, `log1p`, `asinh`, `acosh`, `atanh` → `math.log`;
`cosh`, `sinh`, `tanh`, `expm1` → `math.exp`) is dropped in the slice that ports its member (the later #7566
slices). #7896 dropped `sin`, `cos` and `tan` and removed `math.reduce-trig` (2026-12-22). Dropping them all at once is
also possible, but it changes the manifest of unported members, so it needs its own byte A/B. The pins in
`tests/issue-3526-ir-runtime-manifest.test.ts` move with each row.
