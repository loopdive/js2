---
id: 8653
title: "Prepared: BigInt64Array and BigUint64Array are realm objects"
status: done
completed: 2026-12-23
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: bigint-typed-arrays
sprint: current
goal: ir-full-coverage
related: [7354, 7732, 7978, 8070, 8098, 8168]
assignee: "ttraenkler/bigarr"
# 2026-12-23 (#8653): +10 lines: the two constructors' rows and selectors, appended, and the row builder named so that
# both content types use it. The catalog is the only place a realm row can be declared; the names, sizes and ids live in
# realm-buffer-family.ts and every algorithm outside it.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8653 — BigInt64Array and BigUint64Array on the Prepared path

## Problem

Deno's and Node's primordials name both constructors, copy their own keys and wrap the methods of their prototypes.
The Prepared path's realm held neither: `new BigInt64Array(2)` was the unit abort `unknown class "BigInt64Array"`, and
a program that only asked `typeof BigInt64Array` read `"undefined"`.

## Implementation Plan

Measured 2026-12-22 on main 8543235393 with the lane's probe (Prepared path, standalone): `new BigInt64Array(2)`,
`a[0] = BigInt(5)` and `typeof a[0]` each abort in `__b` with `unknown class "BigInt64Array"`.

**Can the carrier hold the element?** Yes. The realm's BigInt is a narrow carrier (an i64) or a wide one (sign and
32-bit limbs of any count), and both keep the value's low 64 bits in `value`. So ToBigInt64 and ToBigUint64 (§7.1.15-16)
are one field read, and a BigUint64 element of 2^63 or more reads back as a wide carrier of two limbs.

| Part | Module | Reuses |
| --- | --- | --- |
| Element types, constructors, rows, selectors (appended only) | `realm-buffer-family.ts`, `native-realm-catalog.ts` | `elementArrayRows`, one row builder for both content types |
| Element read and converted write | new `runtime/wasmgc/values/realm-bigint-array-bodies.ts` | the buffers' `readBits` / `writeBits`, the BigInt boxes |
| Unsigned box | `bigint-primitive-bodies.ts` | the narrow box |
| Realm family `bigintArray` | `native-realm-requirements.ts` | the TypedArray family's row, now a constant both use |
| Element conversion, content-type TypeErrors | new `ir/program/dynamic-typed-array-content.ts` | `toNumber`; one conversion for `a[i] = v`, `fill`, `set`, `map`, the constructors |
| ToBigInt | none | `bigintOf(…, "reject")` of `BigInt.asIntN` (#8502), since that is on main |

Correctness: every answer as Node's, conversions before the index check, mixed content types the TypeError. What the
path cannot do is an abort by name. A program that names neither constructor keeps its bytes.

Quality: no second TypedArray algorithm. `dynamic-typed-array-elements.ts` keeps its steps and asks the content module
for the conversion; no body of the Number elements is copied.

## Result

Both constructors, their prototypes, own keys, statics and the shared %TypedArray% methods work, with an element
wrapped modulo 2^64 and read back signed or unsigned (`tests/issue-8653-prepared-bigint-arrays.test.ts`, each case
compared with Node).

test262, `TEST262_COMPILER_PATH=ir`, standalone, 74 files that name a BigInt array or the TypedArray harness (24 under
`BigInt/`, the 27 that loop over all constructors, 23 of the Number arrays), run on 2026-12-23 on this branch and on its
base 8543235393: 9 files move from fail to pass, none leaves pass. Of the 24 BigInt files, those still failing stop at a
BigInt literal (`1n`, on main since with PR 8397), SharedArrayBuffer (PR 8529, likewise) or an exception the harness
does not name; the sample was not run again after those landed.

Also changed, beside the arrays:

- Two cases of the #8004 test are rewritten. One pinned that the realm holds no BigInt TypedArray constructor, which is
  no longer so. The other pinned that a write of the global object under a computed key aborts by name; it fails on main
  itself (ceaea116b2), where the write creates the binding, so the case now compares that answer with Node.

Bytes: twenty programs that name no BigInt array (ES5, for-in over the global object, TypedArrays with species, `from`
and `Reflect.construct`, DataView, BigInt, RegExp, Proxy, Symbol, Promise and others) hash the same as on main, measured
again on 2026-12-23 after the review's fixes (main a8997cdcec). With main `f0aaa67440` merged (2026-12-23), 805 of 805
rows of `scripts/prepared-byte-identity.mts` equal that main's.

## Refactoring

The code this change touches, in a commit of its own (the same bytes):

- `dynamic-typed-array-species.ts`: `unlessAbstract` lost two parameters both callers passed alike, and
  `typedArrayCreate` its three tests of one argument's shape (`ofLength` is the length form's check).
- `dynamic-typed-array.ts`: the link to a `newTarget`'s prototype is a function of its own, `linkedToNewTarget`.
- `native-realm-literals.ts`: the scans of the held rows for an id are one set of ids. (`native-realm.ts` has main's
  `holds` for the same, #8706.)
- `dynamic-typed-array.ts` imports the `Arm` type instead of declaring it again.

## Limits

- `sort()` without a comparator aborts by name; main's BigInt comparison (`js.object.bigint-compare`) is not used for it yet.
- Every `Atomics` function (#8540) of a BigInt array but `isLockFree` aborts by name: its steps compute with Numbers.
- Number arrays: writing a BigInt to one stays main's ToNumber abort.
- A Script that deletes a built-in global and reads its name afterwards (`delete this.Int8Array; typeof Int8Array`) is
  refused by name for every constructor the realm holds (Int8Array, Date and Map alike). `BigInt64Array` joins them:
  on main it was no global of the realm, so the program compiled and answered `"undefined"`. The fix is a read of the
  global object for every deleted built-in, not one for this family.
- A function written to a BigInt element is the SyntaxError with its source text, as `BigInt(f)` on main. The text of a class
  or a bound function, and any function's beside `delete` or `Reflect`, is the run-time abort by name there and here.
- A realm constructor written to an element (`a[0] = Array`) aborts, as it does for an Int8Array on main.
- A program that names neither constructor and computes the key (`globalThis["BigInt" + "64Array"]`) still misses it, as
  on main, and a presence test (`"BigInt64Array" in globalThis`) answers `false`; the name is not in the hidden-globals list there, so those programs keep their bytes.
- As for the Number arrays on main: `Object.keys`, `getOwnPropertyDescriptor` and `defineProperty` on a TypedArray's
  own elements abort by name.
- Seen on main, not changed: a program with no source function that calls `BigInt(…)` and converts an unknown value to
  a string is refused (`js.closure.call:0 needs runtime function materialization`).

## Review

An adversarial review of 1283c727d2 (2026-12-23) found:

| Finding | Resolution |
| --- | --- |
| A function written to a BigInt element threw `TypeError: Cannot convert NaN to a BigInt` | Fixed at the cause: ToPrimitive(function, number) answered a boxed NaN, which is right for ToNumber only. ToBigInt takes main's conversion with hint `order` (#8502), which answers the source text, so it throws the SyntaxError. A function whose own `valueOf` answers NaN keeps the TypeError |
| `delete this.BigInt64Array` then `typeof` is refused | Listed under Limits with its family |
| The element order was declared twice | `ELEMENT_CONSTRUCTORS` is derived from `realmArrayElements`, the list the runtime's bodies use |
| The rewritten #8004 cases and `BigInt(Symbol())` were not named | Named under Result |
| `sameContent` was built far from its use | Built where it is used |
| The test file took 290 s | Its cases are three programs, and the compiler's checks of its own data run on the small programs only: 46 s of tests, 81 s with loading the compiler |

Another of the merge with main 4fab5242a3 (2026-12-23, about 110 programs) found one loss, `BigInt64Array.from("123")`
aborting; fixed, with a test.
