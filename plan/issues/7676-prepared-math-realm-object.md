---
id: 7676
title: "Prepared IR path: `Math` is a realm object where a member cannot be proven unchanged"
status: done
completed: 2026-11-29
assignee: ttraenkler/math-realm-object
created: 2026-11-29
updated: 2026-11-29
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: m
es_edition: ES5
related: [7668, 7557, 7666, 7560]
---

# #7676 — `Math` as a realm object on the Prepared whole-program IR path

First tier-3 downgrade of a built-in binding from [#7668](7668-three-typing-tiers.md) (gap h, slice S8, for `Math`). With it, a tier-1 extension: a `Math` the program never obtains stays proven.

## Problem

On the Prepared path a call `Math.m(…)` is folded into the member's intrinsic, which reads no value. The fold is
right only while the member is the built-in's, which `foldsBuiltinMember` (`src/ir/builtin-global-binding.ts`,
#7350) proves: `Math` is never rebound, its value never escapes, and no write in the sources may reach the key `m` on
a realm object. Where that proof fails, `Math` has no value on this path, and the program is refused with
`identifier "Math" is not in scope`.

`test262/harness/propertyHelper.js` holds `Object.defineProperty` as a value on line 28
(`var __defineProperty = Object.defineProperty;`), which the proof counts as a write of every key on any object, and
calls `Math.pow(2, 32) - 1` on line 35. 899 ES5 test files include it.

## Implementation Plan

Target structure: `Math` joins the mechanism `Object` and `Array.isArray` already use. No second dispatcher, no
`Math` special case in the lowering.

| Step | Module | What |
| --- | --- | --- |
| catalog | `src/runtime/contracts/native-realm-catalog.ts` | one family, like `arrayRows`: the row `%Math%` (an ordinary object, [[Prototype]] `%Object.prototype%`; the value properties `{!w, !e, !c}`, the function properties `{w, !e, c}`) and one function row per member, each held on its own; appended to `NATIVE_VALUE_INTRINSICS` |
| name | `src/ir/program/builtin-prototype-keys.ts` | `Math` joins the table of global names the realm serves (`realmConstructorId`'s), family `math`; its members join `BUILTIN_RUNG_NAMES` |
| decision | `src/ir/realm-static-call.ts` `realmReceiverRead` | the one answer to "does this reference of a realm global fold, or read the realm's object": a `Math` call folds where `foldsBuiltinMember` holds (today's rule, unchanged); any other reference reads the object |
| what the realm holds | `src/ir/program/native-realm-requirements.ts` | one `HELD_FAMILIES` row: `%Math%` where the IR reads it, each function member where a constant key of the program names it, all of them where a key may be computed (the rule the prototypes follow, `pinnedMembers`, shared) |
| call | `src/ir/program/dynamic-prototype-methods.ts` `heldBuiltinRungs` | one group of rungs: a member's identity test, answering ToNumber of each argument in order and then the member's intrinsic (the one the fold emits). A replaced member is a source function, which the dispatcher calls; a value that is not callable is its TypeError |
| tag | `src/ir/program/dynamic-object-tag.ts` | `[object Math]` for the object that is the realm's `Math` |

- **Reused**: the realm's read of a built-in by catalog id (`realmIntrinsicRead`, `js.object.intrinsic`), the family
  seeding of the kernel (`familyObjects`, `familyProperties`: no kernel change), the rung table and the built-in
  caller of #7557, the intrinsics and f64 leaves of #7564 / #7666, the constant fold of a `{!w, !c}` value property
  (`nativeConstantStatic`).
- **Not built**: `tierOf` (slice S2 of #7668). The decision stays where it is made today for `Object`
  (`foldsBuiltinMember` proves, `realmReceiverRead` answers what a reference reads), now for `Math` too.
- **Generalised**: nothing beyond `Math` is needed. `Object`'s statics already downgrade the same way (a call that
  does not fold reads `Object.m` off the realm and takes the rung of #7580), and `Array.isArray` is never folded.
  `Number` / `String` statics are not held by any realm (their rows are identity-only), so they have nothing to
  downgrade to.

Code-quality criterion: the Math members are rows of the existing rung table and the Math object is rows of the
existing catalog; no function or table exists once for `Object` and once for `Math`; `src/ir/from-ast.ts` does not
grow; the kernel (`src/runtime/wasmgc`) is not touched.

Acceptance:

- A program whose `Math` members fold today compiles to the same bytes.
- Where the proof fails, a call of an admitted member agrees with node, with a wrong twin that fails: by name, as a
  value, replaced (assignment, `Object.defineProperty`, a held `defineProperty`, an alias, inside a later-called
  function), deleted. Never the built-in after a replacement.
- A member whose body is not exact yet stays refused by its name.
- 0 wrong values, 0 invalid modules, 0 exceptions out of `compile()`.

## Result (2026-11-29)

Measured at main `615c99fad0` (with #7560 and #7667), node v22, this machine.

Two things were built, in #7668's terms:

- **Tier 1 extended: the reachability rule.** The by-key count of `foldsBuiltinMember` exists because a write can
  reach a realm name without spelling it (`(1).constructor`, `X.prototype.constructor`). `Math` has no such route: it
  is no constructor and no value's [[Prototype]], and the global object answers no query on this path. So where no
  reference lets `Math` escape and every kept reference reads one of its own members (or is a `typeof` operand), the
  program never obtains the object, no write of any key reaches it, and its members fold whatever the program writes
  elsewhere (a held `Object.defineProperty`, a computed key). The harness shape is this case.
  `builtin-global-binding.ts`: `readsOwnMember`, the fact `handed`; `NAME_ONLY_REALM_OBJECTS`
  (`builtin-prototype-keys.ts`) lists the objects the rule holds for, with their own keys.
- **Tier 3 fallback: the realm object.** Where `Math` is obtained (an alias, an argument, a write target, the `this`
  of a member it inherits), it is the realm's object and a call reads the member at run time through #7557's identity
  dispatcher.

| bytes | main | first version (realm object only) | head |
| --- | ---: | ---: | ---: |
| lines 27–28 (`var d = Object.defineProperty`) | 53,694 | 53,694 | 53,694 |
| + line 35 (`Math.pow(2, 32) - 1`) | refused | 88,394 | 56,242 |
| + a second and a third call site | refused | 90,711 / 93,017 | 56,278 / 56,312 |
| prelude + `propertyHelper.js` lines 1–35 | refused | 232,316 | 195,814 |
| prelude + whole `propertyHelper.js` | refused | 239,486 (40 s) | 202,855 (27 s) |
| the same with line 35's call replaced by its constant | 200,324 (28 s) | | 200,324 |
| prelude + `Math.pow` (no held `defineProperty`) | 94,506 | 94,506 | 94,506 |

The harness shape cannot be compared with main byte for byte (main refuses it). Its cost over the same program with
the call replaced by a constant is 2,531 bytes, the `pow` leaf and its helpers: the cost of the folded call on main
(94,506 − 91,916 = 2,590 beside the prelude).

**"No other route", checked by reading and by running** (each program holds `Object.defineProperty` and tries to
replace `Math.pow`): `this.Math` at script level and `Object.getOwnPropertyDescriptor(this, "Math")` abort in the
kernel (the global object is identity-only); `globalThis.Math` refuses (`globalThis` is not in scope); a sloppy
function's `this` refuses (a direct call installs no receiver). Routes through a reference the rule sees are
downgrades, and agree with node: a method or a getter on `Object.prototype` that receives `Math` as `this`
(`Math.m()`, `Math.g`), and `w.call(Math)`. Not seen, as before this issue: code the eval provider or `Function`
runs (#7503).

**Where the decision lives.** One place, unchanged: `foldsBuiltinMember` proves, `realmReceiverRead`
(`realm-static-call.ts`) answers what a reference of a realm global reads. `tierOf` was not built.

As built, the fallback:

| Step | Where |
| --- | --- |
| catalog | `native-realm-catalog.ts` `mathRows`: `%Math%` and 37 function rows (ES2026), 33 of them native (`NATIVE_MATH_FUNCTIONS`) |
| name | `builtin-prototype-keys.ts`: family `math` in the table of realm globals; `BUILTIN_RUNG_NAMES.math` |
| read | `identifier-read.ts` (unchanged rule; `realmTypeof` answers `typeof`), `function-object-lowering.ts` (a function only where the row has a [[Call]]) |
| held | `native-realm-requirements.ts`: one `HELD_FAMILIES` row; `functionMembers` is the pin rule the prototypes and `Math` share |
| call | `dynamic-prototype-methods.ts`: one group of rungs; `builtin-method-algorithms.ts` `mathFunction` |
| tag, call of `Math` | `dynamic-object-tag.ts`, `dynamic-value-legalization.ts` (TypeError) |

No kernel file and no backend file changed. `src/ir/from-ast.ts`: 17,044 → 17,040 lines.

Notes:

- The realm object holds every Math function where a key may be computed (a miss of it answers absent). That is
  +28.8 KB, paid only by a program that obtains `Math` and has such a key.
- `Math.PI` and the other value properties fold wherever `Math` is the unchanged global (`{!w, !c}`); a read of one
  was refused before.
- `max` and `min` off an argument vector (`mx.call(null, 1, 2)`) are a named run-time abort. `Math.random`,
  `Math.hypot`, `f16round`, `sumPrecise` are held as functions whose call is the abort of a built-in without a rung.
- A member on a legacy formula (`sin`, `atan2`, …) stays refused by its name on both tiers.
- A call the fold arm refuses for its arity (`Math.max()`, `Math.pow(2)`) stays refused where `Math` is never
  obtained, as on main; the rung answers it where `Math` is obtained.

Not generalised: `Object`'s statics already downgrade this way (#7580), `Array.isArray` never folds, and no realm
holds a `Number` or `String` static. The reachability rule is a table with one row (`Math`); a constructor cannot
join it.

Measurements:

- **The harness lever**: main refuses `assert.js` + `sta.js` + `propertyHelper.js` at
  `identifier "Math" is not in scope`; head compiles it and it runs to its end.
- **40 ES5 files that include `propertyHelper.js`** (every 20th of 809): main 0 compile (40 × the Math refusal); head
  25 compile, 0 pass, the same with the first version and with the rule. Next stops: 25 run-time aborts in a harness
  function body (looked at: `verifyProperty`'s empty array `failures`, twice; a computed key in `verifyEqualTo`; one
  test's `arguments` object), then an empty array that escapes (11), `Date` (2), `Object.freeze` /
  `Object.isExtensible` (2).
- **Byte identity, Prepared path**: 10 programs the same sha256 on main and head (the prelude with and without
  `Math.pow`; four using Math members; `%`; objects; a variable named `max` beside a member named `pow`; a held
  `defineProperty` without Math), and the whole harness with a constant for line 35. Two differ on purpose: both
  read `Math.PI`.
- **Byte identity, ordinary pipeline**: 15 programs × `gc` and `standalone`, 30 of 30 identical.
- **Probes against node in a fresh realm**, each agreement with a wrong twin (`.tmp/p.mts`, not committed): with the
  first version 31 programs (about 190 sub-checks): 18 right, 10 refused, 3 aborted, 0 wrong, 0 invalid, 0
  exceptions. With the rule, 8 route programs: 4 right, 2 refused, 2 aborted, 0 wrong; of the earlier programs
  rerun, the ones that only call members by name now fold (one is refused by the fold arm's arity rule).

Tests: `tests/issue-7676-math-realm-object.test.ts`: 4 agreement programs with wrong twins (never obtained;
obtained; written by every route; strict), 5 refusals, 2 aborts; about 2 min 45 s here. Rows that changed because
the behaviour did: `issue-7666-math-prepared` loses four "a replaced member is refused" rows, `issue-7564-prepared-math`
"a constant" and "Math as a value", `issue-7350-slice1-expando-escape` "Math.abs = f refuses by name",
`issue-7354-h-script-var-dynamic-home` "holding a built-in member", `issue-7354-t2-typeof-standard-globals` its two
`typeof Math` rows (the abort-body row now uses `JSON`).

Open, for a next slice:

1. A call the fold arm refuses for its arity could fold `max` / `min` over every argument, as the rung does.
2. `max` / `min` off an argument vector.
3. The size of the realm object where it is held (a cheaper built-in function object in the kernel).

## Review r1 (2026-11-29)

Findings of the first review and what changed. No behaviour change but the one named under 3.

1. **A citation of a file that does not exist.** `native-realm-catalog.ts` cited `dynamic-math-functions.ts` for the
   algorithm of `NATIVE_MATH_FUNCTIONS`; it is `builtin-method-algorithms.ts` (`mathFunction`). Fixed.
2. **A fragment comment in `from-ast.ts`** ("// (#7350 B3a) the realm's"). Removed; the function's doc line says it.
   `from-ast.ts` keeps its 17,040 lines.
3. **`Math` sat in the constructor table** (`REALM_CONSTRUCTORS` / `FamilyConstructor`, "a constructor … or the Math
   object"), with a `case "math"` in the construct switch that wrote its TypeError. Now:
   - `REALM_CONSTRUCTORS` holds constructors only (`ConstructorFamily` = every family but `math`), so
     `realmConstructorOf` never answers `Math` and the construct switch has no `math` arm.
   - `Math` is a row of `NAME_ONLY_REALM_OBJECTS`, the table of realm objects that are no constructor, which now
     carries the row's id and family beside its own keys (one table, not two). `realmGlobal(name)` reads both tables
     for the three readers that ask "which realm value does this global name": the identifier read, the source walk
     (`programObjects`) and `nativeConstantStatic` (`Math.PI`).
   - `new Math` and `Math()` are the generic construct and call of a value that is an object: a TypeError by
     construction (`new Math()`, `new M()`, `Math()` in the agreement rows).
   - **One behaviour change:** `Math()` in a program that creates no function value is refused at compile time
     (`js.closure.call:0 in a program that creates no function value`), where the removed arm wrote the TypeError.
     That is the path's existing answer for any call through a value in such a program (#7354 F2); a row of the test
     file states it. `new Math()` in the same program is still the TypeError.
4. **`void Math` / `(0, Math)` rows**: waiting for #7678 on main (not merged when this was written).
