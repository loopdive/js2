---
id: 7824
title: "TS 5.9.3 checker crash: Script var initialized by a late-bound Symbol expando assignment (Prepared)"
status: backlog
created: 2026-12-05
updated: 2026-12-05
priority: low
feasibility: hard
reasoning_effort: high
horizon: s
sprint: backlog
goal: ir-full-coverage
parent: 7684
related: [7806, 7713]
depends_on: [7806]
---

# TS 5.9.3 checker crash: Script `var` initialized by a late-bound Symbol expando assignment (Prepared)

## Problem

This follows #7806, which fixed the provenance walk's own checker query. The Prepared path still crashes TypeScript
when a Script-goal top-level `var` is initialized by the expando assignment:

```js
var o = {};
var f = o[Symbol.iterator] = function () {};
var g = (0, o[Symbol.iterator] = function () {});
```

Both fail with TypeScript's `'flags'` invariant: the late-bound expando symbol has no parent. Any type query of
the declared variable throws. To type the variable, TypeScript checks the initializer, and the contextual check of
the function expression reaches the parentless late-bound symbol:

```
getMembersOfSymbol ← getLateBoundSymbol ← getSymbolOfDeclaration ← getSymbolOfNode
  ← getFunctionExpressionParentSymbolOrSymbol ← getResolvedMembersOrExportsOfSymbol ← getExportsOfSymbol
  ← resolveAnonymousTypeMembers ← … ← contextuallyCheckFunctionExpressionOrObjectLiteralMethod
  ← checkFunctionExpressionOrObjectLiteralMethod ← checkExpression ← (BinaryExpression onRight)
  ← checkDeclarationInitializer ← getTypeForVariableLikeDeclaration ← getTypeOfSymbol ← getTypeAtLocation
```

At least two callers type the variable, so no single-site fix exists:

1. `src/compiler/ir-program-presentation.ts` `capturePresentation` calls
   `classify(input.checker.getTypeAtLocation(declaration))` for every top-level `var`. The #7806 work tried making
   this lazy (asked only for a global with a host contract); the compile then failed at the next caller.
2. `src/ir/module-binding-script-var-home.ts` (~:105) calls `checker.getTypeAtLocation(declaration.name)` in the
   script-var home. It is reached from `prepareSourceGlobals` → `inspectDirectBinding` → `scriptVarHomeOf` →
   `sourceDynamicProvenance().scriptVarHome`.

Every later reference to `f` is typed through the same symbol. The fix must therefore keep the checker from typing
this declaration at all, or avoid the contextual check of the function expression. It must not catch the throw,
and must not fall back in a way that skips a proof (same rule as #7806).

## Yield (measured 2026-12-05, main 6652a343)

Zero, so this issue is parked at low priority (project-lead decision, 2026-12-05):

- test262: a grep of `test262/test` for `= <expr>[Symbol.*] = function|class` finds no file. The 61 files with
  `var x = o[Symbol…]` only read the key, and a read does not crash.
- acorn: the script form compiles without this shape (M1, 865/865 on the integration tree).

This is a robustness fix: the compiler crashes on valid input. It brings no gain in conformance or in acorn.

## Implementation Plan

To be written before code. First steps:

- Measure the yield: does acorn or any test262 file on the Prepared path use this shape? If none, keep the priority
  low.
- Candidate designs to compare:
  - answer the variable's classification and script-var home from syntax when the initializer `yieldsRight` to a
    function or class expression, the way #7806 answers the provenance walk;
  - route the remaining type queries for such declarations through `ctx.oracle` with a syntactic short-circuit;
  - a program-level pre-pass that marks late-bound expando declarations so that no caller asks the checker for them.
- Code-quality acceptance: one shared syntactic answer used by every caller, no per-call-site copies, no catch.

## Acceptance

- The two repros above compile on the Prepared path (`target: standalone`) and agree with Node.
- No regression in `tests/issue-7806-prepared-late-bound-expando.test.ts`. Prepared bytes are unchanged, and gc
  output is byte-identical.
