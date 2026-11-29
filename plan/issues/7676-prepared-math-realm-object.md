---
id: 7676
title: "Prepared IR path: `Math` is a realm object where a member cannot be proven unchanged"
status: in-progress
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
