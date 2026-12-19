---
id: 8157
title: "Prepared: native getters called through a value by the realm's built-in caller"
status: done
completed: 2026-12-19
created: 2026-12-18
updated: 2026-12-19
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: compiler
sprint: current
goal: ir-full-coverage
parent: 7557
# 2026-12-18 (#8157): one realm-callable row in the table every `js.object.*` contract is bound in; it cannot live
# elsewhere.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
# 2026-12-19 (#8157): +4 lines: one flag of the source walk (its `let`, one call of the module-level
# `readsDescriptor` in the visit that sees `objectStatic` and `read`, one return entry) and the escape-widened statics
# named once (`heldStatics`) so the flag and `staticValues` read the same set; splitting the walk is its own refactor.
func-budget-allow:
  - src/ir/source-plain-objects.ts::programObjects
---

# Native getters called through a value

## Problem (measured)

Census of the 1,200-file ES2015 sample on main `8fabe15` (`/home/user/lanes/w13/s15-base.jsonl`): 72 files end at the
run-time abort `call through a value of a built-in the realm cannot call` (site `__realm_builtin_caller`). Bucketed by
the built-in the call reaches, the largest single mechanism is an accessor's getter read from its property descriptor
and called with another `this` (`Object.getOwnPropertyDescriptor(Map.prototype, "size").get.call(x)`): Map `size`,
DataView `buffer` / `byteLength` / `byteOffset`, ArrayBuffer `byteLength`, RegExp `global` / `flags` / …
(17 of the 72). The rest are spread over many built-ins that have no algorithm at all yet (Object.assign,
getOwnPropertySymbols, splice, Proxy traps, the annexB String HTML methods, Date setters, …).

Every one of these getters already has a native algorithm in the kernel (`NativeBuiltinFunctionDependencies.algorithms`:
`__realm_Map_size`, the buffer getters, `__realm_regexp_<name>`, Symbol `description`), which a member read reaches.
Only a call through the getter as a value lacked a rung: the dispatcher hands every built-in callee to the realm's
built-in caller, whose identity ladder had no row for them.

## Implementation Plan

**Target structure.**

- `src/ir/program/builtin-prototype-keys.ts`: `NATIVE_GETTER_IDS`, the catalog ids of the natively answered getters
  by the family whose realm holds them (collection, buffer, typedArray, regexp, symbol), built from the contracts' id
  lists (`SIZED_COLLECTIONS`, `BUFFER_GETTER_IDS`, `TYPED_ARRAY_GETTER_IDS`, `REGEXP_GETTER_IDS`,
  `SYMBOL_DESCRIPTION_GETTER_ID`). A test checks it against the catalog: every getter row with a native algorithm but
  the species getters.
- `src/ir/program/dynamic-prototype-methods.ts`: one rung in `heldBuiltinRungs`, an `identityRung` over all held
  getters (`identityTest` takes a list: one SameValue per id, or-ed into one condition) answering `nativeGetter`: one
  realm call `js.object.call-getter(getter, this)`. No name, so it is a rung of
  the caller only, never of a method-call site; not `thisless`, so a detached call reaches it through the caller.
  `heldNonConstructors` picks the ids up, so `new getter()` is IsConstructor's TypeError.
- Gate: `ProgramObjects.readsDescriptors` (`src/ir/source-plain-objects.ts`, the module-level `readsDescriptor`), set
  where the source calls or reads `getOwnPropertyDescriptor` of `Reflect`, calls Object's, or holds Object's as a
  static value, including every static of an escaping `Object` (`var O = Object`, `Object[k]`). Programs without it
  emit nothing new.
- One realm callable `js.object.call-getter (externref, externref) -> externref`: declared in
  `ordinary-object-callables.ts`, listed in the runtime manifest, bound in `native-source-objects.ts` to the kernel's
  existing `method0` (Call of a built-in with no arguments through `callVector`). The brand checks and TypeErrors are
  the kernel algorithms' own.

**Reuse / no duplicate.** No getter algorithm is rewritten in the IR; the rung reuses `identityRung`, the kernel's
call and its getter bodies. The non-weak collections (`SIZED_COLLECTIONS`, `keyed-collections.ts`) and the
TypedArray getter ids (`TYPED_ARRAY_GETTER_IDS`, `realm-buffer-family.ts`) are exported once and replace the copies in
`native-realm-requirements.ts`, `native-realm-collections.ts` and `TYPED_ARRAY_BASE_IDS`. No new IR instruction kind, no new backend body.

**Acceptance.** The getter files of the edition no longer abort in the caller; 0 ES5 pass→not-pass on the 1,200-file
sample; Prepared proving programs byte-identical; the regression test agrees with node. Code quality: one table next
to the other id tables, one rung group in the shape of its siblings, one callable bound like `is-extensible`.

## Result

Regression test: `tests/issue-8157-ir-realm-builtin-caller-rungs.test.ts` (5 programs checked against node: Map/Set
`size` incl. the wrong collection, primitives, a detached call and `new`; DataView/ArrayBuffer/TypedArray getters with
the wrong buffer kind; RegExp `global`/`source`/`flags`, `flags` over an ordinary object's own getters; a descriptor
read through `var O = Object` and through `Object[k]`; Symbol `description` read through
`Reflect.getOwnPropertyDescriptor`), and a check that `NATIVE_GETTER_IDS` is every catalog getter with a native
algorithm but the species getters.

Census, Prepared path, standalone, real harness, `--jobs 1`, 2026-12-19, base `bedad052d` vs branch, on
`/home/user/lanes/w13/cannotcall.txt` plus every ES5/ES2015 file under the getters' directories (193 files):

| subset | files | base pass | branch pass | won | lost |
| --- | --- | --- | --- | --- | --- |
| getter directories | 136 | 67 | 102 | +35 | 0 |
| cannotcall.txt | 72 | 0 | 10 | +10 | 0 |
| union | 193 | 67 | 102 | +35 | 0 |

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, `--jobs 1`, final code) vs `w13/s5-base.jsonl` (main `8fabe15`):
991 → 991 pass, 0 won, 0 lost.

Prepared proving programs (`scripts/prepared-byte-identity.mts`, 805 programs): byte-identical.

**Bytes of other programs.** A program that reads a property descriptor and holds one of the getters' families (an
ES5 test using `propertyHelper.js` with a RegExp, say) now holds the one getter rung and the `call-getter` callable:
its binary changes, its verdict does not (the ES5 guard above). Measured with the review's probes, base `bedad052d`
→ branch: an ES5-style program reading a descriptor and holding a RegExp 73,249 → 73,384 B (+135; +270 with a rung
per getter, before the review), the RegExp getter probe 158,766 → 158,902 B (+136), a buffer and collection probe
117,869 → 118,004 B (+135).

**Not in this slice.** The species getters (`get [Symbol.species]`, held only where the program reads
`Symbol.species`), and the built-ins without any algorithm: Object.assign, getOwnPropertySymbols /
getOwnPropertyDescriptors, setPrototypeOf, Array.prototype splice / copyWithin / flat / flatMap, the annexB String
HTML methods, Proxy traps, Date setters, toLocaleString.
