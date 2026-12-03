---
id: 7710
title: "Prepared IR path: Object.keys on a dynamic object (acorn M1 wall)"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [7684, 7350, 7574, 7694]
---

# #7710 — Prepared IR path: `Object.keys` on a dynamic object

## Problem (measured)

On main `63877b0e` (2026-12-03), the acorn M1 run (umbrella #7684) stops in `parseTopLevel` at
`for (var i = 0, list = Object.keys(exports); …)` over an `Object.create(null)` object. Minimal repro through the
Prepared entry (`wholeProgram: { kind: "prepared-program-required" }`, standalone, `allowJs`):

```js
var e = Object.create(null); e["a"] = 1;
(function () { var l = Object.keys(e); if (l[0] !== "a") throw 0; })();
```

compiles with one abort body: `dynamic operation Object.keys is not reachable on this path yet (#7350 B3bc) has no
Prepared intrinsic`. `keys` is not in `NATIVE_OBJECT_STATICS`, so the static-call fold does not take it, the member read
falls through to `identityOnlyKeyRefusal` and the call aborts.

Ownership: #7350 B3bc is about wrapper objects and the reachable prototypes, not `Object` statics; no open PR on
2026-12-03 touches `Object.keys` (#7710 and #7713 open PRs are the Codex `in` / `valueOf` lanes). The same program with
`Object.getOwnPropertyNames` already compiles and runs (#7574), result a realm array.

## Implementation Plan

`Object.keys(O)` is EnumerableOwnProperties(ToObject(O), key) (§20.1.2.18): the keys `getOwnPropertyNames` lists,
restricted to those whose own descriptor is enumerable. The realm already has every piece; this slice only names `keys`
as native and parameterises the existing own-names body.

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): add `"keys"` to `NATIVE_OBJECT_STATICS`. That alone
   makes the static-call fold (`realm-static-call.ts`), the held-static value (`HELD_OBJECT_STATICS`, `fixed`,
   `identityOnly`) and the call-through-a-value test (`objectStaticTest`) cover it. `DESCRIPTOR_DEPTH` gains
   `keys: [0]`.
2. **Legalization** (`src/ir/program/dynamic-object-statics.ts`): one arm for both `getOwnPropertyNames` and `keys`,
   parameterised by the realm contract (`js.object.own-names` / `js.object.own-enumerable-names`): object → the
   contract, nullish → TypeError, string → the existing String-object abort, number/Boolean → empty array. No second
   copy of the arm.
3. **Contract** (`js.object.own-enumerable-names(object) -> array`): declared next to `js.object.own-names` in
   `src/ir/runtime/contracts/manifest.ts` (both lists) and `src/ir/runtime/ordinary-object-callables.ts`; served in
   `src/backend/wasmgc/resources/native-source-objects.ts` by the same `nativeRealmOwnPropertyNamesDefinition` with an
   `enumerableOnly` flag.
4. **Realm body** (`src/runtime/wasmgc/values/realm-array-bodies.ts`, `buildOwnPropertyNamesDefinition`): with
   `enumerableOnly`, read each string key's attribute word through the kernel's `ownDescriptor` and skip a key without
   `flags.enumerable` — the read `own-key-walk-bodies.ts` (`eachOwnKey`) already does for for-in; reuse that helper
   rather than a second walk. Without the flag the emitted body is byte-identical to today's.
5. **Requirements**: every place that keys on `js.object.own-names` / `getOwnPropertyNames` as "makes an array" takes
   the new contract / `keys` too, through one shared predicate rather than a second literal:
   `native-realm-requirements.ts` (`ARRAY_PROTOTYPE.creates`, the Array family's `contracts`),
   `backend/wasmgc/program/native-realm.ts` (`reserveNativeRealmArrays`' index-formatter flag),
   `ir/source-plain-objects.ts` (`realmFamilies.add("array")` for the direct call and the held value).

Result representation: the realm array `js.object.create-array` makes (#7352/#7579), the same one
`getOwnPropertyNames` returns; nothing new is invented (lane #7694 works on arrays as dynamic values and is unaffected).

Not in scope: `Object.values` / `Object.entries` (same shape; a follow-up if a compile run shows yield), a string
argument (aborts as `getOwnPropertyNames` does).

**Code-quality acceptance:** no duplicated arm or walk — `getOwnPropertyNames` and `keys` share one legalization arm,
one realm body builder and one "array-producing static" predicate; no new file; no func/loc budget grant.

## Acceptance

- The repro compiles with zero abort bodies and runs; the acorn M1 run passes this wall (next wall reported).
- `tests/issue-7710-object-keys.test.ts` (`agreesWithNode`): insertion order, integer-like keys ascending first,
  non-enumerable (`defineProperty`) excluded, inherited excluded, empty object, keys after `delete`, a held
  `Object.keys` value called later, `Object.keys(null)` TypeError.
- `npm run -s check:prepared-bytes` unchanged; gc / ordinary-pipeline bytes unchanged (`byte-diff-corpus --corpus
  sample`); #7574 / #7580 tests still pass.
