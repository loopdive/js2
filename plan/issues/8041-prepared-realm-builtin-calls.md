---
id: 8041
title: "Prepared path: built-ins the realm's caller cannot call — Array.prototype.concat with Symbols (IsConcatSpreadable) and Object.is"
status: done
assignee: ttraenkler/claude-ir-realm-builtin-calls
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7914
related: [7914, 7770, 7934, 8005]
loc-budget-allow:
  # 2026-12-16 (#8041): +1 line, the `"is"` row of NATIVE_OBJECT_STATICS beside its siblings (one name per line is
  # the list's formatted shape; the list is the catalog's one answer to "is this Object static native").
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8041 — built-ins the realm's caller cannot call: concat with Symbols, Object.is

This lane continues #7914 (`plan/issues/7914-realm-builtin-method-algorithms.md`, old lane T-main-red, no open PR).
#7914's slices stay its own; this issue takes the two largest callees of the bucket as measured on main `a68dffe5`.

## Problem (measured)

Run-time abort "call through a value of a built-in the realm cannot call" (`__realm_builtin_caller`): 87 of the 1,200
ES2015 sample files (`/home/user/lanes/s15.jsonl`) and 11 of the 1,200 ES5 ones (`/home/user/lanes/s5.jsonl`), census
on main `68cde243`. The name is misleading: a direct call `Object.is(a, b)` or `[].concat(x)` reaches the same abort
when the realm holds the built-in but no rung (an identity test with an algorithm, `heldBuiltinRungs`) answers it.

**Which built-in.** A local probe (never committed) on `a68dffe5` ended the caller's ladder with one identity test per
`NATIVE_VALUE_INTRINSICS` id, each aborting with its id, and made `js.object.intrinsic` answer `null` for an id the
realm does not hold. A 378-rung chain overflows the lowering's stack in most files, so it named the callee of 16 of the
98 files; each named callee was the method of the file's own directory. By directory, the 98 files are:

| callee (directory) | files | | callee (directory) | files |
|---|---|---|---|---|
| Array.prototype.concat | 15 | | Map.prototype.* | 8 |
| Object.assign | 6 | | Date.prototype getters/setters (+ annexB setYear) | 8 |
| Object.is | 5 | | RegExp.prototype flag getters | 6 |
| Array.prototype slice/splice/map/flat/flatMap | 10 | | annexB String HTML methods | 5 |
| %ArrayIteratorPrototype%.next (`values`) | 4 | | 31 others | ≤ 2 each |

**Why concat aborts.** `arrayConcat` (#7770) had no IsConcatSpreadable (§23.1.3.2.1): it spread by IsArray alone. So
in a program that names `Symbol` the rung was dropped (`dynamic-prototype-methods.ts`) and the value read withheld
(`source-plain-objects.ts`), and every concat call there reached the caller's abort.

**Why Object.is aborts.** `%Object.is%` is in `NATIVE_VALUE_INTRINSICS`, so `realmHoldsStatic("Object.is")` turns off
the static-predicate lowering on the Prepared path, but `is` is not a native Object static: no rung answers it.

## Implementation Plan

1. **IsConcatSpreadable in `src/ir/program/dynamic-array-concat.ts`** (the one concat algorithm, extended, not copied):
   - `isConcatSpreadable(item)`: for an object or function, Get(item, `@@isConcatSpreadable`) (`wellKnownSymbol`, the
     realm's `js.object.get`), ToBoolean (`js.value.to_boolean`) where it is not `undefined`, else IsArray
     (`arrayBrandOfKind`); `false` for a primitive. Where the program admits no Symbol value no object has that key, so
     it is IsArray alone (`isArrayValue`), as before — the gate `arraySpeciesCreate` uses (`b.admitted`).
   - It applies to `this` too (step 5 prepends O to the items), after ArraySpeciesCreate.
   - Where a spreadable item may be a non-array (Symbols admitted), its length is LengthOfArrayLike
     (`lengthOfArrayLike`, `dynamic-array-like.ts`): a spreadable array-like may have a string, negative or throwing
     `length`. Elsewhere every spreadable item is an Array whose `length` is a Number, read as before.
   - The rung filter (`dynamic-prototype-methods.ts`) goes. `methodValues.delete("concat")` (`source-plain-objects.ts`)
     narrows to a program that names a `Symbol` binding of its own (no Symbol family): there String.prototype.concat's
     ToString of an object would reach ToPrimitive, which such a program refuses (`toPrimitive`,
     `dynamic-value-chains.ts`); `tests/prepared-array-concat.test.ts` pins it.
2. **`Object.is` a native Object static**: `"is"` joins `NATIVE_OBJECT_STATICS` (`native-realm-catalog.ts`), and
   `objectStatic` (`dynamic-object-statics.ts`) gains its arm beside its siblings: SameValue by the realm's existing
   `js.object.same-value`, boxed. Both the direct call (`realm-static-call.ts`) and the call through a value
   (`objectStaticTest`) take that one arm.
3. No new module, no new runtime body, no new host import.

Reuse: `arrayConcat`'s loop, `lengthOfArrayLike`, `isArrayValue`/`arrayBrandOfKind`, `wellKnownSymbol`,
`js.object.same-value`, the native-static table and its `objectStatic` switch. Removed: two special cases that kept
concat out of Symbol programs.

Acceptance:

- Correctness: `tests/issue-8041-prepared-realm-builtin-calls.test.ts` agrees with node (spreadable array-like with a
  string length, a non-spreadable array, a falsy and a getter-defined `@@isConcatSpreadable`, a primitive argument,
  `this` spreadable through `.call`, a negative length, a throwing getter; Object.is of NaN, ±0, objects, missing
  arguments, through a value, its `length`). `tests/prepared-array-concat.test.ts` stays green.
- No pass → not-pass on the measured subset or on the ES5 sample.
- Code quality: one concat algorithm with one spreadability predicate; Object.is one row and one arm of the existing
  static table; no function or file over its budget.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --jobs 1 --timeout-s 300`, 2026-12-16. Base = main
`a68dffe5` (`/home/user/wt-base`), branch = this change. Every branch non-pass was re-run on the final code.

| Set | Files | Base | Branch | Lost |
| --- | --- | --- | --- | --- |
| every ES5 + ES2015 file under `built-ins/Array/prototype/concat/` | 58 | 10 | 37 | 0 |
| every ES5 + ES2015 file under `built-ins/Object/is/` | 21 | 4 | 21 | 0 |
| every ES5 + ES2015 file under `built-ins/String/prototype/concat/` (the other `concat` value) | 21 | 21 | 21 | 0 |
| regression set: other ES5/ES2015 files naming `concat` or `Object.is`, every 60th file under `built-ins/Object/` | 65 | 53 | 55 | 0 |
| ES5 guard: every ES5-sample file (`/home/user/lanes/s5.txt`) naming `concat`, `Object.is` or `Symbol` (9) + 60 evenly spaced others; base `s5-main.jsonl` / `s5.jsonl` | 69 | 43 | 48 | 0 |

Of the 98 sample rows of the abort, the 20 in these two directories: 15 pass.

Still failing in `concat/` (21), each a later, named gap: a constructor's `@@species` the realm does not honour (8),
`Proxy` (6), typed arrays, a RegExp receiver and the cross-realm `create-proto-from-ctor-realm-*` (5, an unattributed
`unreachable`), `parseInt` and `Number.MAX_SAFE_INTEGER` not in scope (2).

Not done here (next slices, by the bucket table above): Object.assign (6 sample rows), the Array copy family
(slice/splice/map/flat/flatMap species, 10), Map.prototype iterators and getters (8), Date getters (8), RegExp flag
getters (6). `Reflect.setPrototypeOf` and a non-throwing `Reflect.defineProperty` (#8005's next slice) were not
reached.

Tests: `tests/issue-8041-prepared-realm-builtin-calls.test.ts` (node agreement); `tests/prepared-array-concat.test.ts`
(5, including the shadowed-`Symbol` program) and `tests/issue-3518-native-realm-requirements.test.ts` (catalog list
gains `%Object.is%`) green. `tests/issue-2375-object-is-native.test.ts` "a mixed (any) receiver still routes to the
host __object_is path" fails on base `a68dffe5` too (checked with this change's catalog line reverted).
gc output: every change is on the Prepared path (the dynamic-value legalization, `tryLowerRealmStaticCall` behind
`createsFunctionObjects`, the native realm's catalog); `byte-diff-corpus` was not run.
