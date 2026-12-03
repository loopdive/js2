---
id: 7608
title: "Prepared IR path: `globalThis` as a value — the realm's global object (one identifier arm on #7609 A1)"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
parent: 7354
depends_on: [7609]
related: [7354, 7609, 7607]
assignee: "ttraenkler/claude-ecstatic-mayer"
# 2026-12-03: src/ir/from-ast.ts +2, the `global-object` arm of the identifier-read switch (one `case` and its
# `emitDynGlobalObject()` return), beside its sibling `realm-intrinsic` arm; the classification and the predicate live
# in identifier-read.ts and builtin-global-binding.ts.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #7608 — Prepared path: `globalThis` as a value

## Problem

On the Prepared IR path (`TEST262_COMPILER_PATH=ir`), `globalThis` read as a value refuses:
`ir/from-ast: identifier "globalThis" is not in scope in <module-init>` (inside a function: the unit's run-time
abort). #7609 A1 made script-level `this` the realm's global object (`dyn.global_object`, sealed); `globalThis` names
the same object (§19.1.1, the global object's own `globalThis` property, whose value is [[GlobalThisValue]]).

The test262 runner turns every script-level `this` of a test body into `(globalThis as any)`
(`rewriteScriptTopLevelThis`, `tests/test262-runner.ts`), so ES5 rows that pass `this` along hit this refusal too.

### Measured (2026-12-03, main `04b84aa916`, local 4-core box)

ES5 scope (`scripts/test262-edition-scope.ts paths`, 9029 files), IR path, standalone, `TEST262_CHUNK_TOTAL=102`,
chunks 5, 30, 55, 80 (352 rows, a sample — not the whole edition): 183 pass. First blocker `identifier "globalThis"
is not in scope`: **13 rows (3.7 %)**, the largest named compile refusal in the sample. Most of them also need
another mechanism (the `Function` constructor, direct eval), so the yield of this slice alone is measured on the
rows after the change, not assumed.

## Implementation Plan

Binding: CLAUDE.md "IR path: code quality comes first". `src/ir/from-ast.ts` must not grow by more than the one
switch arm.

### Where it lives, what it reuses

1. **Pristine rule** (`src/ir/builtin-global-binding.ts`, `builtinGlobalFacts`). `globalThis` is pristine when no
   source binds or writes the name (the existing `bindings` fact, which already counts declarations, assignments and
   writes through a global-object alias) and the checker resolves it to its own global `globalThis` symbol (no
   declaration: the lib does not declare it, so `libOnly` can never answer it). One more disjunct in `pristine`, no
   new fact.
2. **Read classification** (`src/ir/identifier-read.ts`, `classifyIdentifierRead`): one kind, `global-object`, for
   `globalThis` read while pristine — asked of the same resolver predicate `realmIntrinsicRead` asks
   (`isPristineBuiltinGlobal`, set only on the Prepared native-dynamic lane), so the ordinary pipeline's
   classification and bytes are unchanged.
3. **Lowering** (`src/ir/from-ast.ts`): the arm emits `dyn.global_object`, the instruction `lowerThis` emits for
   script-level `this`. No new IR instruction, no new legalization.
4. **The realm holds the object** (`src/ir/source-plain-objects.ts`, `programObjects`): `globalObject` is also set by
   a pristine `globalThis` reference, through one exported predicate shared with step 2
   (`readsGlobalThisObject` beside `GLOBAL_ALIASES`), so "the program reads the global object" and "this read lowers
   to it" cannot drift.

The seal stays: a property read, write or enumeration of the global object through `globalThis` ends at the run-time
abort, as through `this` (#7609 A1). `globalThis.N` reads of script bindings are #7607 slices B/C.

### Acceptance

- Node agreement (fresh realm, with a wrong twin): `globalThis === this` at script level, in a function, through a
  `var`, a closure and an object field; `typeof globalThis`; truthiness; strict and sloppy scripts.
- Refusal / abort unchanged where it must be: a source `var globalThis`, `globalThis = …`, a member read or write
  through `globalThis` (sealed, run-time abort).
- Ordinary-pipeline bytes identical for programs that name `globalThis`; `check:prepared-bytes` differences
  explained.
- Sample rows re-run: no pass lost; every new pass listed.
- **Quality:** one pristine rule, one classification kind, one shared "reads the global object" predicate, the
  existing `dyn.global_object` instruction; no new module, no `func-budget-allow`.
