---
id: 7846
title: "TS 5.9.3 checker crash in semantic diagnostics on a top-level Symbol-keyed function expando"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
related: [7806, 7824, 7285]
---

# TS 5.9.3 checker crash in semantic diagnostics on a top-level Symbol-keyed function expando

Found by the review of #7285 (PR #7896, RV, 2026-12-06), reproduced here. A sibling of #7806, which fixed the same
TypeScript crash where the IR's provenance walk asked for the type; here the semantic-diagnostics pass asks.

## Problem (measured, main `cbeeaf7c`, 2026-12-06)

This one-line Script (plain JS, no import or export) makes `compile` throw instead of compiling or refusing:

```js
var o = {}; o[Symbol.toPrimitive] = function (h) { return "h=" + h; };
```

| Entry | Options | Result |
|---|---|---|
| `compile` (`src/index.ts`) | `target: "gc"`, `fileName: "test.js"`, `allowJs` | throws |
| `compile` (`src/index.ts`) | `target: "standalone"`, same | throws |
| `compile` (`src/test262/test262-prepared-entry.ts`) | `preparedOptions()` (no `skipSemanticDiagnostics`) | throws |
| the same | `runnerOptions()` (`skipSemanticDiagnostics: true`) | no crash: the test262 runner is unaffected |

The throw is `TypeError: Cannot read properties of undefined (reading 'flags')`.
- js2 frames: `getUserSemanticDiagnostics` (`src/checker/index.ts`, the `program.getSemanticDiagnostics(sf)` call) ←
  `analyzeMultiSource` ← `analyze` / `present` (`test262-prepared-entry.ts`).
- TypeScript 5.9.3 frames: `getMembersOfSymbol` ← `getLateBoundSymbol` ← `getSymbolOfDeclaration` ← `getSymbolOfNode` ←
  `getFunctionExpressionParentSymbolOrSymbol` ← `getResolvedMembersOrExportsOfSymbol` ← `getExportsOfSymbol` ←
  `resolveAnonymousTypeMembers` ← `resolveStructuredTypeMembers` ← `getSignaturesOfStructuredType`.

A function expression assigned to a late-bound (Symbol-keyed) expando of a top-level Script `var` makes the checker
resolve the function's parent symbol through the expando, whose late-bound member it has not created yet.

## Implementation Plan (to write before code)

- Bisect the minimal trigger: `Symbol.iterator` versus `toPrimitive`, a function versus an arrow, `var` versus
  `let`/`const`, Script versus module. #7806 measured `Symbol.iterator` on a prototype and on `{}`.
- Decide where js2 stops the checker from typing this declaration. Per #7806's rule there is no try/catch around
  TypeScript and no defensive fallback: a guard that recognizes the shape before the query, or a named refusal.
  Note that the query here is TypeScript's own diagnostics walk, not an IR query; the fix site differs from #7806's.
- Check #7824 (a Script global initialized by the expando assignment), which may share the root.
- Acceptance: the one-liner compiles or refuses by name on every entry in the table; a test row per entry; gc output
  byte-identical on the sample corpus.
