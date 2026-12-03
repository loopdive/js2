---
id: 7710
title: "Prepared IR path: Object.keys and Object.hasOwn on a dynamic object (acorn M1 walls)"
status: done
completed: 2026-12-03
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

# #7710 — Prepared IR path: `Object.keys` and `Object.hasOwn` on a dynamic object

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

The next program-level refusal on the acorn run is `var hasOwn = Object.hasOwn || …`: `dynamic operation Object.hasOwn
is not reachable on this path yet (#7350 B3bc) has no Prepared intrinsic`, for the same reason (`hasOwn` is not in
`NATIVE_OBJECT_STATICS`). Repro (refuses on `63877b0e`, compiles and runs after this change):

```js
function fallback(obj, p) { return Object.prototype.hasOwnProperty.call(obj, p); }
var hasOwn = Object.hasOwn || fallback;
if (!hasOwn({ a: 1 }, "a")) throw new Error("bad");
```

acorn's own spelling, `Object.hasOwn || (function (obj, p) { … })`, refuses earlier on both `63877b0e` and this branch
with `logical-value-unsupported` (`||` with a closure-literal right operand has no dynamic carrier); that is a separate
gap, not in scope here.

## Implementation Plan

`Object.keys(O)` is EnumerableOwnProperties(ToObject(O), key) (§20.1.2.18): the keys `getOwnPropertyNames` lists,
restricted to those whose own descriptor is enumerable. `Object.hasOwn(O, P)` (§20.1.2.13) is ToObject(O) (a TypeError
for `undefined` / `null` before the key is converted), ToPropertyKey(P), HasOwnProperty — the steps
`Object.prototype.hasOwnProperty` already runs, in another order. The realm has every piece; this slice names both
statics as native and parameterises the existing code.

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): add `"keys"` and `"hasOwn"` to
   `NATIVE_OBJECT_STATICS`. That alone makes the static-call fold (`realm-static-call.ts`), the held-static value
   (`HELD_OBJECT_STATICS`, `fixed`, `identityOnly`) and the call-through-a-value test (`objectStaticTest`) cover them.
   `DESCRIPTOR_DEPTH` gains `keys: [0]` and `hasOwn: [0, 0]`.
2. **Static → contract map** (`src/ir/runtime/contracts/manifest.ts`, next to `ORDINARY_OBJECT_RUNTIME_FEATURES`):
   `OWN_KEY_LIST_STATICS` (`getOwnPropertyNames` → `js.object.own-names`, `keys` → `js.object.own-enumerable-names`,
   typed by `OrdinaryObjectRuntimeFeature`), its `OwnKeyListContract` type, `isOwnKeyListStatic(string | undefined)`
   and `OWN_KEY_LIST_CONTRACTS`. Every place that keyed on `js.object.own-names` / `getOwnPropertyNames` as "makes an
   array" asks these instead of a second literal: `native-realm-requirements.ts` (`ARRAY_PROTOTYPE.creates`, the Array
   family's `contracts`) and `ir/source-plain-objects.ts` (`realmFamilies.add("array")` for the direct call and the
   held value). The backend's index-formatter flag (`reserveNativeRealmArrays` in
   `backend/wasmgc/program/native-realm.ts`) asks the served rows instead (`formatsIndexKeys`, step 5), so no new
   backend → ir value import grows the import-cycle ratchet.
3. **Legalization** (`src/ir/program/dynamic-object-statics.ts`, `objectStatic`):
   - one arm for `getOwnPropertyNames` and `keys`, calling `OWN_KEY_LIST_STATICS[name]`: object → the contract,
     nullish → TypeError, string → the existing String-object abort, number/Boolean → empty array. `keys` keeps only
     the String-object guard (`unlessStringObject`): every key the root or Function.prototype lacks is a
     non-enumerable built-in, so the partial-intrinsic guards of `unlessUnheldOwnKey` cannot change its answer.
   - a `hasOwn` arm: the nullish kinds throw ToObject's TypeError before the key; the others convert the key
     (`withKey`) and answer per kind by `ownPropertyOfKind`. `byKind`'s split is generalised to `splitKinds(test)`, which
     both use.
4. **Shared HasOwnProperty** (`src/ir/program/own-property-guards.ts`, `ownPropertyOfKind`): the per-kind answer
   `ownProperty` (`builtin-method-algorithms.ts`, hasOwnProperty / propertyIsEnumerable) had inline — object or function
   → `js.object.has-own` behind `unlessUnheldOwnKey`, number/Boolean → false, string → abort — moved out unchanged and
   called by both. The Boolean boxing it needs, `boxedBoolean`, moves to `dynamic-value-chains.ts` next to
   `booleanConst`.
5. **Contract** (`js.object.own-enumerable-names(object) -> array`): declared next to `js.object.own-names` in
   `manifest.ts` (both lists) and `ordinary-object-callables.ts`; both rows in
   `src/backend/wasmgc/resources/native-source-objects.ts` come from one `ownKeyListRow(contract)`, which passes the
   contract id to `nativeRealmOwnPropertyNamesDefinition` and marks the row `formatsIndexKeys`. The definition derives
   two explicit choices from the id: `enumerableOnly` for the builder, and no partial-receiver abort for the enumerable
   variant (every property a partial intrinsic's bag leaves out is a catalog row, all non-enumerable by
   `NativeRealmProperty`'s type).
6. **Realm body** (`src/runtime/wasmgc/values/realm-array-bodies.ts`, `buildOwnPropertyNamesDefinition`): built on the
   realm's one own-key walk, `eachOwnKey` (`own-key-walk-bodies.ts`), instead of its own ownKeys → argument-vector
   walk. `eachOwnKey`'s attribute read now depends on the caller naming a `word` local; with `enumerableOnly` the body
   names one and appends a string key only where `word & enumerable`. The array is created before the walk.
   `getOwnPropertyNames`' body changes bytes but not semantics (array creation before `ownKeys`; `local.set` + `local.get`
   of the key instead of `local.tee`); the for-in body is byte-identical.

Result representation: the realm array `js.object.create-array` makes (#7352/#7579), the same one
`getOwnPropertyNames` returns; `hasOwn` answers the realm's boxed Boolean, as `hasOwnProperty` does.

Not in scope: `Object.values` / `Object.entries` (same shape; a follow-up if a compile run shows yield), a string
argument (aborts as `getOwnPropertyNames` does), Symbol-keyed properties in tests (`Symbol(…)` does not compile on the
Prepared path yet), the `||`-with-closure-literal refusal above.

**Code-quality acceptance:** no duplicated arm or walk — `getOwnPropertyNames` and `keys` share one legalization arm,
one realm body builder on `eachOwnKey`, one row helper and one "array-producing static" map; `hasOwn`,
`hasOwnProperty` and `propertyIsEnumerable` share one per-kind HasOwnProperty answer; no new file; no func/loc budget
grant.

## Acceptance

- The `keys` repro and the `hasOwn` repro compile with zero abort bodies and run.
- `tests/issue-7710-object-keys.test.ts` (`agreesWithNode`): insertion order, integer-like keys ascending first,
  non-enumerable (`defineProperty`) excluded, an enumerable accessor listed and a non-enumerable one skipped, inherited
  excluded, empty object, keys after `delete`, a function with an expando, an array, `Object.keys(Object)` and
  `Object.keys(Object.prototype)` empty, a held `Object.keys` value, `Object.keys(null)` TypeError; a string argument
  aborts at run time.
- `tests/issue-7710-object-has-own.test.ts` (`agreesWithNode`): own true, inherited / missing false, a non-enumerable
  own key true, false after `delete`, an integer key, a key object with `toString`, `hasOwn(null, k)` a TypeError
  without converting `k`, `hasOwn(5, "x")` false, the repro shape, a held `Object.hasOwn`.
- `npm run -s check:prepared-bytes`: only rows that use `getOwnPropertyNames` may change, by the body change in step 6;
  gc / ordinary-pipeline bytes unchanged; #7574 / #7580 / #7354 O5 tests still pass.
