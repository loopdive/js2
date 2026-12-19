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

- **Escape** (new `src/ir/global-object-escape.ts`, one concern): `globalObjectEscapesAt(node, isPristineGlobal)` says
  whether a use of the global object can read keys it does not spell (alias, argument, return, computed key, a call of
  an inherited `Object.prototype` method through it, a used `Object.defineProperty` result); `mayBeGlobalFunctionThis`
  names a sloppy function's or object literal method's `this` (never strict code or a class member). A source method
  called through the global object (`this.get()`) is no escape: its own `this` is judged where it is spelled.
  `KEYED_OBJECT_STATICS` is the one list of key-reading `Object` statics, shared with `script-var-properties.ts`, which
  then observes every Script var (two-line hook, kept minimal: the `with` lane edits it too).
- **Annex B** (`annexb-block-function-values.ts`): `blockFunctionReference` is the one reference-splitting rule (block
  binding vs var binding), shared by the homes' `resolve` and the new `blockVarProperties`; an observed block
  function's fresh var binding is a Script property binding (`objectProperty: true`, no global), its evaluation writes
  the property (`setEvalGlobalVar`, the same store an eval's block function uses), and `scriptVarProperties.owns` /
  `resolves` answer for it. `scriptGlobalDeclarationKeys` lists those names first (B.3.2.2 runs in place of step 12).
- **Own misses** (`native-realm-requirements.ts`): the enumeration (declared + hidden keys) is described where a for-in
  walks the global object (as before) or the Script plan says `readsUndeclaredKeys` (the global object escapes, or the
  source spells a key next to it that no declaration, sloppy write or realm global names), so the existing
  partial-shape miss proof covers every such read and a program that cannot miss keeps its base output; a literal
  Function body's declaration-only source no longer counts as a second Script (`bindsRealm`, moved from
  `validation.ts` to `startup.ts` and shared).
- `readsDynamicGlobal` asks `readsScriptVarProperty` (a superset of `readsEvalGlobalProperty`), so the #5092 mixed
  conditional proof sees a property-backed var as dynamic.

Quality criterion: no new parallel model of the global object; each mechanism extends the existing one (script
property bindings, partial-shape misses, Annex B homes); no copied reference-resolution logic.

## Result

Measured 2026-12-18 on this branch after merging main d9bd1558f (base = a clean worktree of d9bd1558f), census
`prepared-census.mts --harness real --jobs 1`.

- Family (the 48 files, list `.tmp/family.txt`): base 0 → branch 11 pass.
  - Passing: the 7 Annex B `*-global-init.js` files, S11.1.2_A1_T1/T2, 11.2.3-3_8, 15.2.3.6-4-625gs.
  - `language/statements/try/12.14-13.js` passed before the review fixes and fails again, as on base. A sloppy
    function called plainly (`e()`) writes `this.k`, a key nothing else names. Proving that key an own miss needs the
    global object's enumeration in every program whose functions write `this.k`, which is every ES5 constructor:
    about +5 KB in each (c1 66,685 → 71,924 bytes when measured). The fixes keep base size here; the trade-off is
    recorded under "Review".
- Guards (2,148 files: ES5 guard 1,500 + ES2015 guard 600 + family 48), compared with the da995e6f rows in
  `main.jsonl` / `es2015-base600.jsonl`: 0 lost, 54 won (most of them from main's own progress since da995e6f).
  ES5 guard 1,271/1,500 pass, ES2015 guard 356/600 pass.
- Byte identity: `scripts/prepared-byte-identity.mts`, base d9bd1558f vs head, 805 programs, empty diff.
- Size (reviewer probes `.tmp/review/sizes.mts`, base d9bd1558f → head, in bytes):

  | probe | base | before fixes | head |
  |---|---|---|---|
  | g1 `this.x` read of a declared var | 26,444 | 31,468 | 26,444 (identical hash) |
  | g2 `getOwnPropertyDescriptor(this, "x")` | 28,361 | 33,475 | 28,361 (identical hash) |
  | c5 strict `function G(){return this}` | 24,778 | 32,502 | 24,778 (identical hash) |
  | c1 constructor and prototype methods | 66,685 | 72,078 | 66,685 (identical hash) |
  | c2 | 57,596 | 63,521 | 57,596 (identical hash) |
  | c3 `inc() { …; return this; }` | 59,845 | 66,121 | 66,121 (a real escape, see Review 3) |

- Remaining in the family: 17 Annex B files that need `$262.evalScript` (eval lane). 12 files read the realm's
  built-in globals as own properties (`Object.getOwnPropertyDescriptor(this, "isNaN")`, `this.Object`,
  `escape`/`unescape`); the global object's catalog row does not list them as properties yet (a realm-catalog slice).
  Also open: getOwnPropertyNames of the global object; the asyncHelpers harness tests and `$262.createRealm`; a
  Script's top-level function declaration as a property (CreateGlobalFunctionBinding); 12.14-13 (above).

Test: `tests/issue-8143-prepared-global-object-bindings.test.ts` (5 cases, including the reviewer's probes b12, e1, e2,
c5 and c1).

## Review

Adversarial review, 2026-12-18. The verdict was "no wrong results; programs that never let the global object escape
compile larger". Each finding and how it was resolved:

1. **should-fix: the key list was attached whenever the global object was held.** Fixed. The new plan field
   `IrModuleInitPlan.readsUndeclaredKeys` is set by `scriptVarProperties` only when the global object escapes, or the
   source spells a key next to it that no declaration, sloppy write or realm global names. It is validated: `true`,
   and only next to `declaredProperties`. `native-realm-requirements.ts` attaches the enumeration only then, or for a
   for-in (as on base). g1 and g2 are byte-identical to base.
2. **should-fix: `mayBeGlobalFunctionThis` ignored strict mode.** Fixed with `isStrictFunction(fn, false)`; the
   module signal is not inferred, as for script tests. c5 is byte-identical to base.
3. **should-fix: a method call through `this` counted as an escape.** Fixed. A call through the global object
   escapes only when the member is an inherited `Object.prototype` key (`OBJECT_PROTOTYPE_KEYS`). A source method
   gets the object as its own `this`, which is judged where that method spells it. For soundness, an object
   literal's method or accessor `this` now counts too (reviewer probe b12, which threw before and now returns). c1
   and c2 are byte-identical to base.
   - Rebuttal for c3: its growth comes from `return this` in `Counter.prototype.inc`, not from a method call.
     `var f = Counter.prototype.inc; f()` returns the global object in sloppy code. Telling the two apart needs a
     call-flow analysis, so it stays an escape.
4. **should-fix: duplicated list.** Fixed. `KEYED_OBJECT_STATICS` is exported from `global-object-escape.ts` and
   used by both modules.
5. **nit: keyed-static check.** Fixed. The callee must now be the pristine `Object`, and a used
   `Object.defineProperty` result is an alias. A tagged template through a member counts as a call. Probes e1 and e2
   threw before and now return.
6. **nit: process.** The census, byte identity and sizes are recorded under "Result".
   - Trade-off left for the lead: 12.14-13, also under "Result".
