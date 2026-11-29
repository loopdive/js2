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

First tier-3 downgrade of a built-in binding from [#7668](7668-three-typing-tiers.md) (gap h, slice S8, for `Math`).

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

Measured at main `ca1d5a7f93` (with #7560 and #7667 merged), node v22, this machine.

**Which proof failed, and where the decision lives.** The refusal came from the identifier read: `Math` had no value
(`classifyIdentifierRead` answered `unresolved`) once `foldsBuiltinMember` (`builtin-global-binding.ts`) said no,
because `var d = Object.defineProperty` counts as a write of every key on any object. The decision is unchanged and
in one place: `foldsBuiltinMember` proves, and `realmReceiverRead` (`realm-static-call.ts`) answers what a reference
of a realm global reads. A folded call reads nothing; any other reference is now the realm's `Math`. `tierOf` was
not built.

As built:

| Step | Where |
| --- | --- |
| catalog | `native-realm-catalog.ts` `mathRows`: `%Math%` and 37 function rows (ES2026: the 35 of ES2015, `f16round`, `sumPrecise`), 33 of them native (`NATIVE_MATH_FUNCTIONS`) |
| name | `builtin-prototype-keys.ts`: family `math` in the table of realm globals; `BUILTIN_RUNG_NAMES.math` |
| read | `identifier-read.ts` (unchanged rule; `realmTypeof` answers `typeof`), `function-object-lowering.ts` (the read is a function only where the row has a [[Call]]) |
| held | `native-realm-requirements.ts`: one `HELD_FAMILIES` row; `functionMembers` is the pin rule the prototypes and `Math` share |
| call | `dynamic-prototype-methods.ts`: one group of rungs; `builtin-method-algorithms.ts` `mathFunction` |
| tag, call of `Math` | `dynamic-object-tag.ts` (one list of realm objects that name their tag), `dynamic-value-legalization.ts` (TypeError) |

No kernel file and no backend file changed. `src/ir/from-ast.ts`: 17,044 → 17,040 lines.

Deviations from the plan:

- **The realm holds every Math function where a key may be computed**, not only the ones the program names. A held
  `Object.defineProperty` is called with a run-time key, and `Math` is a fully modelled object (a miss answers
  absent), so every key must be there. This is the pin rule of the prototypes, and it is what makes the harness
  shape cost what it does (below).
- `max` and `min` called off an argument vector (`mx.call(null, 1, 2)`) are a named run-time abort: the vector's
  count is known only at run time. At a call site they fold every argument.
- `Math.PI` and the other value properties now fold wherever `Math` is the unchanged global (they are
  `{!w, !c}`); before, a read of one was refused. `Math.random`, `Math.hypot`, `f16round` and `sumPrecise` are held as
  functions whose call is the run-time abort of a built-in without a rung.
- A member on a legacy formula (`sin`, `atan2`, …) stays refused by its name, also off the realm's `Math`.

Not generalised, and why: `Object`'s statics already take this route (a call that does not fold reads the static off
the realm and takes #7580's rung), `Array.isArray` never folds, and no realm holds a `Number` or `String` static
(their rows are identity-only), so nothing else had the same refusal with the same fix.

Measurements:

- **Probes against node in a fresh realm**, each agreement with a wrong twin (`.tmp/p.mts`, not committed; run before
  the merge of main, and the committed test repeats the main ones after it): 31 programs, about 190 sub-checks. 18
  right, 10 refused, 3 aborted, 0 wrong, 0 invalid, 0 exceptions. Right: members by name with signed zeros; argument
  rules; functions as values (`===`, `typeof`, `length`, `name`, through a variable, through `call`); descriptors and
  own-property queries; a member replaced by assignment, `defineProperty`, a held `defineProperty`, an alias, an
  accessor, inside a later-called function; a value that is not callable; a deleted member; strict code. Refused or
  aborted for a reason of their own, not Math's: `in` (no Prepared intrinsic), `arguments.length` in a function
  expression, a string's `length`.
- **The harness lever** (`assert.js` + `sta.js` + `propertyHelper.js` + a trivial body): main stops at
  `identifier "Math" is not in scope` (lines 1–35 and the whole file). Head compiles both and the whole file runs to
  its end.
- **40 ES5 files that include `propertyHelper.js`** (every 20th of 809): main 0 compile (40 × the Math refusal). Head
  25 compile, 0 pass. Next stops: 25 run-time aborts in a harness function body (three looked at: `verifyProperty`'s
  empty array `failures`, twice; a computed key in `verifyEqualTo`; one test's `arguments` object), then compile
  refusals: an empty array that escapes (11), `Date` (2), `Object.freeze` / `Object.isExtensible` (2).
- **Byte identity, Prepared path**: 10 programs the same sha256 on main and head (the prelude with and without
  `Math.pow`; four using Math members; `%`; objects; a variable named `max` beside a member named `pow`; a held
  `defineProperty` without Math). Two differ on purpose: both read `Math.PI`.
- **Byte identity, ordinary pipeline**: 15 programs × `gc` and `standalone`, 30 of 30 identical.
- **Cost of the dynamic arm.** Lines 27–28 alone: 53,694 bytes. With line 35: 88,394 (+34.7 KB). Of that, 28.8 KB is
  the Math object with its 37 functions (about 780 bytes per built-in function object in the kernel's ladders), 4.9
  KB the first member and its rung. Each further call site of the same member: +2.3 KB; a second member: +1.6 KB.
  In the whole harness: 200,324 bytes and 28 s without line 35's call, 239,486 bytes and 40 s with it (one run each
  on a loaded machine). This is above the bar #7557 set (+8 KB, +0.7 s).

Tests: `tests/issue-7676-math-realm-object.test.ts` (8 agreement programs with wrong twins, 5 refusals, 1 abort;
about 4.5 minutes here). Rows that changed because the behaviour did: `tests/issue-7666-math-prepared.test.ts` loses
four "a replaced member is refused" rows, `tests/issue-7564-prepared-math.test.ts` loses "a constant" and "Math as a
value", `tests/issue-7350-slice1-expando-escape.test.ts` loses "Math.abs = f refuses by name". Each is now an
agreement row in the new file.

Open, for the next slice:

1. **Size.** Hold only the functions a constant key names where no computed key can reach `Math`: where every use of
   the realm's `Math` value is a member read by a constant own key. That is a fact about the IR the realm
   requirements do not have today. The other way is a cheaper built-in function object in the kernel.
2. `max` / `min` off an argument vector.
3. A pristine `Math` call of another arity (`Math.max(1, 2, 3)`, `Math.pow(2)`) is still refused by the fold arm; the
   rung answers it, so the fold arm could hand it over.
