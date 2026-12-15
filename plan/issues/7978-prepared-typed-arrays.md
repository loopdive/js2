---
id: 7978
title: "Prepared IR path: the ES2015 TypedArray constructors in the buffer family (§23.2), first slice"
status: done
assignee: ttraenkler/claude-ir-typedarrays
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7932, 7354, 7996]
loc-budget-allow:
  # 2026-12-15 (#7978): the TypedArray rows beside the buffer rows they extend (#7976 plans the catalog's split by
  # family); +4 lines where `js.object.get` / `js.object.set` take the integer-indexed arm (`native-realm-buffers.ts`).
  - src/runtime/contracts/native-realm-catalog.ts
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #7978 — TypedArray constructors on the Prepared path (first slice)

## Problem

Measured on main 68cde243 (ES2015 1,200-file census sample `/home/user/lanes/s15.jsonl`): `identifier "Float64Array"
is not in scope` 90 files, `unknown class "Int8Array"` (and siblings) about 20 more: about 9% of ES2015. Almost all
come from the harness `testTypedArray.js`, which names every constructor as a value.

## Implementation Plan

Extend #7932's buffer family in its own shape; no second mechanism.

- **Catalog** (`native-realm-catalog.ts`): `TYPED_ARRAY_ELEMENTS` (DataView's eight plus `Uint8Clamped`), sizes,
  `%TypedArray%` (length 0, no global name) with %TypedArray.prototype%'s getters `buffer`, `byteLength`,
  `byteOffset`, `length`; nine constructors (length 3, [[Prototype]] %TypedArray%) and prototypes with
  `BYTES_PER_ELEMENT`. Unmodelled prototype methods (`fill`, `set`, `subarray`, …) are keys only: a read aborts by
  name. `BUFFER_FAMILY_CONSTRUCTORS` / `BUFFER_FAMILY_CONTRACTS` are the family's one list each. Brand `typedArray`.
  `resize` leaves ArrayBuffer.prototype's key list: no buffer is resizable, so the harness's feature test reads
  `undefined`. `UNHELD_TYPED_ARRAY_CONSTRUCTORS` (BigInt64/BigUint64/Float16) are absent globals.
- **Storage** (`realm-buffer-bodies.ts`): the one carrier `$RealmBuffer` gains `[[TypedArrayName]]` (the element
  selector). Its byte read/write (`readBits` / `writeBits`), element layouts (`ELEMENT_LAYOUTS`, plus ToUint8Clamp
  via `f64.nearest`), `byElement` and `allocate` are shared, not copied; the getter answers `length`.
- **TypedArray bodies** (`realm-typed-array-bodies.ts`, new): `create-typed-array`, `create-typed-array-view`
  (offset alignment), `typed-array-length` (window, NaN = to the end), `typed-array-set`, and the kernel-side element
  index and element read.
- **Backend** (`native-realm-buffers.ts`): reserves and fills them; `withTypedArrayElements` puts the
  integer-indexed [[Get]]/[[Set]] arm (§10.4.5.4-5) in front of `js.object.get` / `js.object.set`, where the realm
  holds the family.
- **IR** (`dynamic-typed-array.ts`, new): construction in specification order: ToIndex of a length; a realm
  ArrayBuffer viewed (offset, then length); an Array with its default iterator (`defaultIteratedArray`), a
  TypedArray, or an object without `@@iterator` read as an array-like (LengthOfArrayLike, Get, ToNumber, write). The
  element type is an i32 value, so `new C(…)` of a constructor reached through a value (`testWithTypedArrayConstructors`)
  is the same construction after one identity test per constructor (`constructTypedArrayThroughValue`, in the
  `dyn.construct` legalization).
- **Tag**: each constructor's prototype answers `[object <Name>]` (`dynamic-object-tag.ts`).

Refused by name, never silent: an iterable that is no Array ("a TypedArray from an iterable object"), every
unmodelled prototype method (`fill`, `set`, `subarray`, `slice`, …) and static (`from`, `of`: compile refusal
`Int32Array.from is not reachable`), BigInt64/BigUint64/Float16 arrays (absent globals), resizable buffers (#7932's
refusal), detaching. A `js.object.set` of a non-Number value on a TypedArray index from the kernel traps
(`unreachable`): ToNumber there could call the program; the IR's own writes convert first.

Acceptance:

- Correctness: `tests/issue-7978-prepared-typed-arrays.test.ts` agrees with Node on construction from every source
  kind, element conversion for all nine types, views and their RangeErrors, the getters, constructors as values and
  constructed through a value; it checks two refusals.
- No ES5 pass is lost; no pass lost on the lane subset.
- Code quality: one carrier, one byte read/write and one element-layout table shared by DataView and TypedArray,
  one construction for nine constructors, each new module beside its sibling.

## Result

Measured 2026-12-15, base = clean main 68cde243 (`/home/user/wt-base`), branch = this change, census tool
`scripts/ir-census/prepared-census.mts --harness real --jobs 2`, on a shared box (load 12-14).

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `built-ins/TypedArray*`, every 4th of 995 | 249 | 0 | 10 | 0 |

| ES5 sample `/home/user/lanes/s5.txt` (base: its census `s5.jsonl` on 68cde243): the first 120, then every 4th of the rest | 390 | 305 | 305 | 0 |

The ES5 run is a partial guard (390 of the sample's 1,200 files; the box's load made the whole sample too slow). One
branch file first ended with "child exited" (a worker killed for memory under load) and passes when re-run alone.
ES5 programs never hold the buffer family, the only state in which the changed `js.object.get` / `js.object.set`
bodies and `dyn.construct` legalization differ.

What blocks the subset's other files (branch run): 226 files `identifier "Float16Array" is not in scope` — the
harness's `typeof Float16Array` / `FA === Float16Array`. The absent-global proof
(`builtin-global-binding.ts`) gives up on any source naming a reflective route, and the harness calls
`Object.getPrototypeOf`. Then `Array.from` (compile refusal) and `Array.prototype[Symbol.iterator]` (run-time
abort), which `makeArray` / `makeIterable` need. 9 files fail at the run-time abort where `verifyProperty` deletes or
redefines a constructor's identity-only `name` / `length` or reads through %TypedArray.prototype%'s identity-only
keys, as ArrayBuffer and DataView do; 2 need `Reflect` (the harness's `isConstructor`); 1 needs `Int32Array.from`.

## Review

No subagent tool was available in this session, so no fresh-context adversarial review was run; the lead's review
of the PR is the first one. Self-review against the plan: the DataView byte loops became `readBits` / `writeBits`
and `byElement` takes the element list, so DataView and TypedArray share one copy; the TypedArray IR module imports
`toIndex` from `dynamic-buffer.ts` and is dispatched from `dynamic-realm-construction.ts`, so the two modules have no
cycle.

Next slice: (1) the absent-global proof for names no source can write in spite of a reflective route (or a run-time
`HasProperty(global, name)` for `typeof`), (2) `Array.from` over an array-like and an Array, (3) %TypedArray.prototype%
methods by measured use.

Test: `tests/issue-7978-prepared-typed-arrays.test.ts`.
