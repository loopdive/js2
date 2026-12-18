---
id: 8143
title: "Prepared IR path: the Script's bindings as properties of an escaping global object; Annex B block functions' var bindings; proven own misses"
status: done
assignee: ttraenkler/global
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
related: [7609, 7949, 8045, 7372, 8004]
---

# #8143 — the global object's own properties on the Prepared path

## Problem

ES5 files on the Prepared IR path (`TEST262_COMPILER_PATH=ir`) abort at run time in the realm's identity-only
`%GlobalObject%` (`builtins:unmodelled:%GlobalObject%`): a property operation on the global object found a key the
realm does not store and cannot prove absent. Census of `.tmp/es5/all.jsonl` (da995e6f): 48 files; re-measured on
this branch's base 5c9da18e (2026-12-18, `prepared-census.mts --harness real`): 0/48 pass.

Three causes, measured by reducing the files:

1. A Script `var` is a property of the global object only where the program spells a literal key next to a syntactic
   global object (`this.x`, `Object.getOwnPropertyDescriptor(this, "x")`). An alias (`var g = this`,
   `fnGlobalObject()`, a sloppy function's `return this`) or a method call through it (`this.hasOwnProperty("x")`)
   reaches the same object, and the key aborts.
2. An Annex B block function's new var binding (B.3.2.2) is a home, never the global object's property, and
   `scriptGlobalDeclarationKeys` gives up on any block function, so a for-in of the global object aborts too.
3. A key the Script and the realm's globals do not name (`this.missing`, `this.hasOwnProperty`) is a proven own miss
   only where the program also runs a for-in (`globalEnumeration` was gated on `js.object.for-in-keys`).

## Implementation Plan

- **Escape** (new `src/ir/global-object-escape.ts`, one concern): `globalObjectEscapesAt(node)` says whether a use of
  the global object can read keys it does not spell (alias, argument, return, computed key, method call through it);
  `mayBeGlobalFunctionThis(node)` names a sloppy function's `this`. `script-var-properties.ts` (two-line hook, kept
  minimal: the `with` lane edits it too) then observes every Script var.
- **Annex B** (`annexb-block-function-values.ts`): `blockFunctionReference` is the one reference-splitting rule (block
  binding vs var binding), shared by the homes' `resolve` and the new `blockVarProperties`; an observed block
  function's fresh var binding is a Script property binding (`objectProperty: true`, no global), its evaluation writes
  the property (`setEvalGlobalVar`, the same store an eval's block function uses), and `scriptVarProperties.owns` /
  `resolves` answer for it. `scriptGlobalDeclarationKeys` lists those names first (B.3.2.2 runs in place of step 12).
- **Own misses** (`native-realm-requirements.ts`): the enumeration (declared + hidden keys) is described wherever the
  Script's keys are known, so the existing partial-shape miss proof covers every read; a literal Function body's
  declaration-only source no longer counts as a second Script (`bindsRealm`, moved from `validation.ts` to
  `startup.ts` and shared).
- `readsDynamicGlobal` asks `readsScriptVarProperty` (a superset of `readsEvalGlobalProperty`), so the #5092 mixed
  conditional proof sees a property-backed var as dynamic.

Quality criterion: no new parallel model of the global object; each mechanism extends the existing one (script
property bindings, partial-shape misses, Annex B homes); no copied reference-resolution logic.

## Result

Family (the 48 files, list `.tmp/family.txt`): 0 → 12 pass (base 5c9da18e vs branch, same box, 2026-12-18).

- Passing now: the 7 Annex B `*-global-init.js` files, S11.1.2_A1_T1/T2, 11.2.3-3_8, 15.2.3.6-4-625gs, 12.14-13.
- Remaining: 17 Annex B files that need `$262.evalScript` (eval lane); 12 that read the realm's built-in globals as
  own properties (`Object.getOwnPropertyDescriptor(this, "isNaN")`, `this.Object`, `escape`/`unescape`): the global
  object's catalog row does not list them as properties (a realm-catalog slice); getOwnPropertyNames of the global
  object; the asyncHelpers harness tests and `$262.createRealm`; a Script's top-level function declaration as a
  property (CreateGlobalFunctionBinding with its value at instantiation) is not modelled yet.

Test: `tests/issue-8143-prepared-global-object-bindings.test.ts`.
