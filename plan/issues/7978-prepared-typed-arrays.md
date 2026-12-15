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
---

# #7978 — TypedArray constructors on the Prepared path (first slice)

## Problem

Measured on main 68cde243 (ES2015 1,200-file census sample `/home/user/lanes/s15.jsonl`): `identifier "Float64Array"
is not in scope` 90 files, `unknown class "Int8Array"` (and siblings) about 20 more: about 9% of ES2015. Almost all
come from the harness `testTypedArray.js`, which names every constructor as a value.

## Implementation Plan

Extend #7932's buffer family in its own shape; no second mechanism.

- **Catalog** (`realm-buffer-family.ts`, the buffer family's names and contracts beside `native-realm-catalog.ts`,
  which re-exports them and keeps only the rows): `TYPED_ARRAY_ELEMENTS` (DataView's eight plus `Uint8Clamped`), sizes,
  `%TypedArray%` (length 0, no global name) with %TypedArray.prototype%'s getters `buffer`, `byteLength`,
  `byteOffset`, `length`; nine constructors (length 3, [[Prototype]] %TypedArray%) and prototypes with
  `BYTES_PER_ELEMENT`; `ELEMENT_SIZE` is the one table of element sizes. Unmodelled prototype methods (`fill`, `set`, `subarray`, …) are keys only: a read aborts by
  name. `BUFFER_FAMILY_CONSTRUCTORS` / `BUFFER_FAMILY_CONTRACTS` are the family's one list each. Brand `typedArray`.
  `resize` leaves ArrayBuffer.prototype's key list: no buffer is resizable, so the harness's feature test reads
  `undefined`. `UNHELD_TYPED_ARRAY_CONSTRUCTORS` (BigInt64/BigUint64/Float16) are absent globals. The TypedArray
  constructors are their own realm family (`typedArray`, which holds `buffer`), so a program with only ArrayBuffer
  or DataView carries none of the TypedArray rows, bodies or literals.
- **Storage** (`realm-buffer-bodies.ts`): the one carrier `$RealmBuffer` gains `[[TypedArrayName]]` (the element
  selector). Its byte read/write (`readBits` / `writeBits`), element layouts (`ELEMENT_LAYOUTS`, plus ToUint8Clamp
  via `f64.nearest`), `byElement` and `allocate` are shared, not copied; the getter answers `length`.
- **TypedArray bodies** (`realm-typed-array-bodies.ts`, new): `create-typed-array`, `create-typed-array-view`
  (offset alignment), `typed-array-length` (window, NaN = to the end), `typed-array-set`, and the kernel-side element
  index and element read.
- **Integer-indexed keys** (`realm-typed-array-keys.ts`, new): `js.object.typed-array-key(object, key)`, the
  CanonicalNumericIndexString test (§7.1.21): an array index, -1 for any other canonical numeric key (`-1`, `1.5`,
  `-0`, `4294967295`, `NaN`, …), -2 for an ordinary key or object. The realm has no Number::toString, so it scans
  the key against the shapes Number::toString writes; a key of more than 15 significant digits is a named abort.
- **Internal methods** (`realm-typed-array-access.ts`, new): `withTypedArrayAccess` puts the integer-indexed arm in
  front of the kernel's `js.object.get` / `set` / `has` / `delete` (§10.4.5.2-7); the other internal methods
  (own keys, own descriptors, defineProperty, integrity, `Object.create` with a TypedArray prototype) abort by name
  on a TypedArray. The backend (`native-realm-buffers.ts`) only reserves the functions and wires the table, and only
  where the realm holds the TypedArray family.
- **IR** (`dynamic-typed-array.ts`, new): construction in specification order: ToIndex of a length; a realm
  ArrayBuffer viewed (offset, then length); an Array with its default iterator (`defaultIteratedArray`), a
  TypedArray, or an object without `@@iterator` read as an array-like (LengthOfArrayLike, Get, ToNumber, write). The
  element type is an i32 value, so `new C(…)` of a constructor reached through a value (`testWithTypedArrayConstructors`)
  is the same construction after one identity test per constructor (`constructTypedArrayThroughValue`, in the
  `dyn.construct` legalization, only where the realm holds the family). A write `ta[k] = v` of a value that may not
  be a Number calls ToNumber before the element store (`typedArrayElementWrite`, §10.4.5.5 step 1.b).
- **Tag**: a TypedArray answers `[object <Name>]` from its own element selector (`js.object.typed-array-tag`); the
  prototypes themselves are ordinary objects (`[object Object]`).

Refused by name, never silent: an iterable that is no Array ("a TypedArray from an iterable object"), every
unmodelled prototype method (`fill`, `set`, `subarray`, `slice`, …) and static (`from`, `of`: compile refusal
`Int32Array.from is not reachable`), BigInt64/BigUint64/Float16 arrays (absent globals), resizable buffers (#7932's
refusal), detaching, the TypedArray internal methods above, and a non-Number element write that reaches the kernel's
`js.object.set` without the IR's ToNumber (`__realm_buffer_typed-array-element-write-of-an-unconverted-value`):
ToNumber there could call the program.

Acceptance:

- Correctness: `tests/issue-7978-prepared-typed-arrays.test.ts` agrees with Node on construction from every source
  kind, element conversion for all nine types, views and their RangeErrors, the getters, constructors as values and
  constructed through a value, integer-indexed keys and the ToNumber of an element write; it checks the refusals.
- No ES5 pass is lost; no pass lost on the lane subset.
- Code quality: one carrier, one byte read/write and one element-layout table shared by DataView and TypedArray,
  one construction for nine constructors, each new module beside its sibling.

## Result

Measured 2026-12-15 after the review fixes, branch = this change merged with main 4bbea4e9, census tool
`scripts/ir-census/prepared-census.mts --harness real` on an idle box. Base = clean main 68cde243
(`/home/user/wt-base`) for the subset, and the sample's own census `/home/user/lanes/s5.jsonl` (68cde243) for ES5.

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| ES2015 `built-ins/TypedArray*`, every 4th of 995 (`--jobs 2`) | 249 | 0 | 10 | 0 |
| ES5 sample `/home/user/lanes/s5.txt`, whole (`--jobs 3`) | 1,200 | 959 | 961 | 0 |

The two ES5 gains come from main's commits since 68cde243 (ES5 programs never hold the TypedArray family). The
subset's 10 passes are the same files before and after the review fixes.

Size of programs without a TypedArray (`compileAfterRpc`, Prepared path, bytes), main 4bbea4e9 → branch: a DataView
program 94,433 → 94,374; `new` of user constructors in a program holding an ArrayBuffer 74,839 → 74,780; the same
without a buffer 61,131 → 61,131.

What blocks the subset's other files (branch run): 226 files `identifier "Float16Array" is not in scope` — the
harness's `typeof Float16Array` / `FA === Float16Array`. The absent-global proof
(`builtin-global-binding.ts`) gives up on any source naming a reflective route, and the harness calls
`Object.getPrototypeOf`. Then `Array.from` (compile refusal) and `Array.prototype[Symbol.iterator]` (run-time
abort), which `makeArray` / `makeIterable` need. Files fail at the run-time abort where `verifyProperty` deletes or
redefines a constructor's identity-only `name` / `length` or reads through %TypedArray.prototype%'s identity-only
keys, as ArrayBuffer and DataView do (11 files end at a run-time abort); 1 needs `Reflect` (the harness's
`isConstructor`); 1 needs `Int32Array.from`.

## Adversarial review

A fresh-context review agent read the diff and the plan (2026-12-15) and tried to prove the quality and correctness
goals were not met. Each finding was fixed or rebutted in the follow-up commit; a check is a Node-agreement or a
named-abort test in `tests/issue-7978-prepared-typed-arrays.test.ts` unless stated.

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | Blocker: a non-Number element write (`a[0] = "5"`, an object with `valueOf`) traps bare | Fixed: the IR's `putValue` calls ToNumber before the element store (`typedArrayElementWrite`, §10.4.5.5); a non-Number that still reaches the kernel's `set` is the named abort `…element-write-of-an-unconverted-value` |
| 2 | Blocker: canonical numeric keys (`a[-1]`, `a[1.5]`, `a["-0"]`, `a[4294967295]`) fall to ordinary properties | Fixed: `js.object.typed-array-key` (`realm-typed-array-keys.ts`) decides CanonicalNumericIndexString exactly up to 15 significant digits (longer: named abort); such keys read `undefined`, are not `in`, and writes are dropped |
| 3 | Blocker: only [[Get]]/[[Set]] overridden | Fixed: `in`/`hasOwnProperty` and `delete` follow §10.4.5.2/.7; own keys, own descriptors, defineProperty, integrity levels and `Object.create(ta)` abort by name (`…internal-method-the-realm-does-not-model`) |
| 4 | `@@iterator` read skips the unmodelled-key guard (DataView source traps bare) | Fixed: guarded by `unmodelledKeyPath`; named abort "a TypedArray from an object whose @@iterator the realm does not know" |
| 5 | `@@toStringTag` answered for the prototypes themselves | Fixed: the tag comes from the instance's element selector (`js.object.typed-array-tag`); the prototypes are `[object Object]` |
| 6 | A function source is treated as a length | Fixed: a function is an object source (array-like / iterable); it carries no realm brand, so the brand tests are skipped for it |
| 7 | An Array source is not copied before conversion | Fixed: IterableToList (`listOf`) reads every element before the first ToNumber |
| 8 | ArrayBuffer/DataView-only programs grew 24-33 % | Fixed: TypedArray is its own realm family (`typedArray`, holding `buffer`); rows, bodies, literals, the kernel arms and the `dyn.construct` path exist only where it is held. Measured under Result: those programs are 0-59 bytes smaller than main |
| 9 | +118-line catalog grant splittable; element sizes stated twice | Fixed: the family's names and contracts moved to `realm-buffer-family.ts`; `ELEMENT_SIZE` is the one size table; no `loc-budget-allow` grant remains |
| 10 | Construction dispatch through a type hack | Fixed: `dynamic-realm-construction.ts` dispatches the `typedArray` family by its own case |
| 11 | Duplications | Fixed: `unlessUndefined` replaces DataView's `narrowed`; `branded` is `requireBrand`'s test; `rangeErrorWhere` underlies `rangeErrorAbove`; `isBranded` is the getter's and the key test's one prologue; `withTypedArrayAccess` is the one prologue for every kernel entry; idiom helpers come from `emit-idioms.ts` |
| 12 | Nit: raw bodies in the backend, magic parameter indices, `type Definition` in three files | Fixed: bodies live in `src/runtime/wasmgc/values/`, the backend wires a table; indices are named (`elementAccess(d, first)`, the scan's `L`); one exported `Definition` in `realm-buffer-bodies.ts` |
| 13 | Nit: an index integer test that cannot fail; a 9-arm `elementSize` chain inlined; `typedArrayConstruction` exported without a user | Fixed: the test is gone (the key is already an array index); `elementSize` is one shift of a packed table; the export is gone |

Rebutted or left by name, with a reason:

- `new Int8Array(2 ** 31)` is a RangeError where Node allocates: the realm's buffers are capped at 2^30 - 1 bytes
  (#7932's `MAX_BYTE_LENGTH`); an allocation limit, as an engine's own.
- `DataView(…)` / a TypedArray constructor called without `new` through a value traps bare: the call-through-value
  path of every realm constructor (#7932), not this change.
- Object literals with a `valueOf` method as a length or offset, `arguments`, a RegExp-like source, JSON, subclasses:
  compile refusals of other mechanisms (object literal methods as values, `arguments`, `class extends`).
- `new %TypedArray%()` through `Object.getPrototypeOf(Int8Array)`: the named abort of its `ThrowTypeError` row.

Next slice: (1) the absent-global proof for names no source can write in spite of a reflective route (or a run-time
`HasProperty(global, name)` for `typeof`), (2) `Array.from` over an array-like and an Array, (3) %TypedArray.prototype%
methods by measured use.

Test: `tests/issue-7978-prepared-typed-arrays.test.ts`.
