---
id: 7806
title: "TS 5.9.3 checker crash on late-bound Symbol expando (Prepared)"
status: done
completed: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7713]
depends_on: [7713]
---

# TS 5.9.3 checker crash on a late-bound Symbol expando (Prepared)

## Problem (measured)

On the Prepared path (`src/test262/test262-prepared-entry.ts`, the runner options of
`tests/helpers/prepared-node-agreement.ts` with `scriptGoal: true`), on base `b2b4a981` (the #7713 head), this Script
fails the whole compile:

```js
function P(){} var pp = P.prototype; pp[Symbol.iterator] = function () { return 1; };
var o = {}; o[Symbol.iterator] = function () {};   // same failure on its own
```

`IrProgramDriverInvariantError` `unexpected-internal-throw` (stage `build`, unit `module-init`):
`Cannot read properties of undefined (reading 'flags')`. TypeScript 5.9.3 stack:

```
getMembersOfSymbol ← getLateBoundSymbol ← getSymbolOfDeclaration ← getSymbolOfNode
  ← getFunctionExpressionParentSymbolOrSymbol ← getResolvedMembersOrExportsOfSymbol ← getExportsOfSymbol
  ← resolveAnonymousTypeMembers ← resolveStructuredTypeMembers ← getSignaturesOfStructuredType
```

The late-bound expando symbol has no parent. Our caller: `refuseImplicitDynamicFlows`
(`src/ir/source-dynamic-contracts.ts`) visits every expression and asks `carries`, i.e. `walk`
(`src/ir/source-dynamic-provenance.ts`), whose first step is `checker.getTypeAtLocation(node) === any`. With an
instrumented build, the query throws on two nodes: the assignment `pp[Symbol.iterator] = function () {…}` and, once
the assignment is no longer queried, the function expression itself. No crash with `export {}` (module goal), inside a
function, as `P.prototype[Symbol.iterator] = …`, or with a non-function value. acorn's real script form fails here
at `pp[Symbol.iterator] = function () {…}`, the last wall before acorn M1.

## Implementation Plan

Module: `src/ir/source-dynamic-provenance.ts`, `walk` only. The project lead rules out catching the throw and any
fallback that skips the provenance proof.

What `walk` needs the type for: only the question "is the checker type `any`?" (the first evidence of a dynamic
value). At the two crashing nodes, syntax already answers it:

- **Assignment `a = b` and comma `a, b`.** The value is the right operand's. `walk` already answered these through
  `walk(node.right)` in `binaryCarries`. Move these two cases ahead of the type query so the assignment node is never
  typed. (Review correction: the checker's type is not always the right operand's. For an assignment declaration,
  `module.exports = …` and the expando kinds whose right side is an object literal, `checkBinaryLikeExpression`
  returns `leftType`. The runtime value is still the right operand's, which is what `walk` asks about.)
- **A function or class expression** (review correction: not every fresh value; `{...y}` with `y: any` is checker
  `any`): its checker type is never `any`, so skip the query and fall through to the same syntactic answer as
  before. For a function expression that is `may-carry` → true (closures are not modelled) and `evident` → false.
- **Reuse:** the right-operand test is `yieldsRight` in `src/ir/analysis/carrier-expression.ts` (exported). The
  function-or-class test is a small predicate local to provenance. (Review correction: `isFreshValue` in
  `src/ir/realm-member-writes.ts` means "not a realm object" there and is not borrowed.)
- No new type query, so `ctx.oracle` is not involved. The other queries on this path (`getContextualType` on the
  function expression in `refuseImplicitDynamicFlows`) measured clean once `walk` stops typing these nodes.

Code-quality criterion: one guard line for each case inside `walk`, reusing `yieldsRight`.
`binaryCarries` loses the two moved cases instead of keeping duplicates. No try/catch and no defensive branch.

## Acceptance

- Both minimal repros compile at Script top level and agree with node, including a check that the key was stored.
- The controls agree with node: module goal (`export {}`), inside a function, `P.prototype[Symbol.iterator] = …`,
  a non-function value.
- `tests/issue-7713-prepared-script-symbol.test.ts` and `tests/prepared-symbol-property-keys.test.ts` pass.
- byte-diff-corpus sample vs `b2b4a981`: IDENTICAL. `check:prepared-bytes`: no rows changed.
- acorn script-form dogfood (no peels) passes this statement. Report the next refusal or M1.

## Result

Fix commit `71c63d60` (on `b2b4a981`), `src/ir/source-dynamic-provenance.ts` `walk`:

- An `=` or `,` binary is answered as `walk(node.right)` before the type query. The two cases moved out of
  `binaryCarries`.
- The type query is skipped for `isFreshValue(node)`. `isFreshValue` is now exported from
  `src/ir/realm-member-writes.ts`.

There is no catch, no fallback and no new type query.

- Tests: `tests/issue-7806-prepared-late-bound-expando.test.ts` has 6 cases.
  - Both Script repros fail on base with the `'flags'` invariant and agree with node on head, including the
    stored-key checks.
  - The four controls (in a function, `P.prototype[…]`, a non-function value, module goal) agree on both.
  - With `issue-7713-prepared-script-symbol` and `prepared-symbol-property-keys`: 27/27 pass.
- Not in scope, seen while writing the test: calling the expando method (`new P()[Symbol.iterator]()`) at Script top
  level is refused by #7713's rule (`identifier "Symbol" is not in scope`).
- Bytes: byte-diff-corpus sample, base `b2b4a981` vs head, is IDENTICAL (2226 identical binaries, 0 rows differ).
  `check:prepared-bytes` (`scripts/prepared-byte-identity.mts`): 805 rows, 0 changed.
- acorn: int tree `claude/inspiring-gates-0vbz2g-7806-int` is the #7713 int head `4f153015` plus this fix. Ran
  `pnpm dogfood:acorn-prepared --form script --self-parse` with no peels. Result: acorn 8.16.0, 865 checks,
  compiled in 246.9 s, 5393465 bytes, 0 imports, `run: completed`. That is M1.
- Gates: loc and func budget (both bases), coercion-sites, oracle-ratchet, dead-exports, compiler-boundaries
  inventory, import-cycles and typecheck all pass.

### Review fixes

Commit on `d3ff7357` (adversarial review of `71c63d60`):

- The query skip is narrowed from `isFreshValue` to function, arrow and class expressions, by a predicate local to
  `src/ir/source-dynamic-provenance.ts`. `isFreshValue` is private again in `src/ir/realm-member-writes.ts`.
- The `=`/`,` guard reuses `yieldsRight` from `src/ir/analysis/carrier-expression.ts` (now exported) instead of a
  second operator test.
- `=` and `,` stay ahead of the query, apart from `binaryCarries`. Moving the whole binary dispatch ahead of the
  query is not safe: TypeScript 5.9.3 types `+` as `any` when no operand is a number, BigInt, string or `any`
  (`[] + []`, `{} + {}`, `g + g` for a function `g`, probed), while the `evident` walk of those operands is false.
- The comment and the plan no longer claim the checker types `=` by its right operand.
- Test: a nested receiver `a.b[Symbol.iterator] = function () {}` at Script top level (crashed on `b2b4a981`).

Fresh exact-head review of `264902a8`: APPROVE, no blocker. Its findings are settled here:

- Two answers change by design, both towards the runtime value:
  - A cast to `any` on the right of `=` or `,` (`x = (1 as any)`, JS `x = /** @type {any} */ (o.p)`) is no longer
    seen, because `walk(node.right)` strips the cast before the query. That is the gap `walk` already has for a bare
    cast operand (`var z = (1 as any)`, `a || (1 as any)`). References to such a binding are still typed through
    `bindingCarries`. test262 and acorn scripts carry no TS or JSDoc casts, and the corpus bytes are identical.
  - Where the checker types an assignment declaration by its left (`module.exports = {}`, the object-literal expando
    kinds), the walk now answers by the right operand, which is the runtime value.
- Test: comma-wrapped `(0, o[Symbol.iterator] = function () {})` at Script top level. The arrow and class arms
  of the skip have no compiling repro: a later, unrelated check refuses a Script top-level closure without a
  return type annotation.
- `isFunctionOrClassExpression` repeats the inline test in `src/ir/logical-assignment-name-targets.ts`. Folding
  the two into one shared predicate is left to a cleanup outside this fix.
- The comment on the skip is reworded.

### Follow-up (not fixed here, tracked as #7824): a Script global initialized by the expando assignment

`var f = o[Symbol.iterator] = function () {};` and `var f = (0, o[Symbol.iterator] = function () {});` at Script
top level still fail with the same `'flags'` invariant. Any type query of the declared variable throws: TypeScript
checks the initializer to type the variable, and contextually checking the function expression reaches the
parentless late-bound symbol.

```
getMembersOfSymbol ← getLateBoundSymbol ← getSymbolOfDeclaration ← getSymbolOfNode
  ← getFunctionExpressionParentSymbolOrSymbol ← getResolvedMembersOrExportsOfSymbol ← getExportsOfSymbol
  ← resolveAnonymousTypeMembers ← … ← contextuallyCheckFunctionExpressionOrObjectLiteralMethod
  ← checkFunctionExpressionOrObjectLiteralMethod ← checkExpression ← (BinaryExpression onRight)
  ← checkDeclarationInitializer ← getTypeForVariableLikeDeclaration ← getTypeOfSymbol ← getTypeAtLocation
```

Callers that type the variable (at least two, so no single-site fix exists):

1. `src/compiler/ir-program-presentation.ts` `capturePresentation`,
   `classify(input.checker.getTypeAtLocation(declaration))` for every top-level `var`. Making it lazy (asked only for
   a global with a host contract) was tried. The compile then fails at the next caller.
2. `src/ir/module-binding-script-var-home.ts` (~:105), `checker.getTypeAtLocation(declaration.name)` in the
   script-var home, reached from `prepareSourceGlobals` → `inspectDirectBinding` → `scriptVarHomeOf` →
   `sourceDynamicProvenance().scriptVarHome`.

Every later reference to `f` is typed through the same symbol, so the fix must keep the checker from typing this
declaration at all (or avoid the contextual check of the function expression). It needs its own design.
