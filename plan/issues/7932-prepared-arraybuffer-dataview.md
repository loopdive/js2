---
id: 7932
title: "Prepared IR path: ArrayBuffer and DataView over native byte storage (ES2015 §24.1, §24.2)"
status: done
assignee: ttraenkler/claude-es2015-typedarrays
created: 2026-12-09
updated: 2026-12-09
completed: 2026-12-09
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7274, 7354, 7996]
---

# #7932 — ArrayBuffer and DataView on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) the realm held no binary-data built-in:
`ArrayBuffer`, `DataView` and every TypedArray constructor were unknown names, so each file naming one failed to
compile (`identifier "DataView" is not in scope`, `unknown class "ArrayBuffer"`).

Measured 2026-12-09 on main a9df2da8d (local IR standalone, `tests/test262-chunk-dynamic.test.ts`):

- 300 `built-ins/DataView` and `built-ins/ArrayBuffer` files (235 DataView): 0 pass, 289 compile errors.
- 280 mixed TypedArray, TypedArrayConstructors, ArrayBuffer and DataView files: 0 pass, 271 compile errors.

Where the family's ES2015 files are (the ES2015 rows of the edition classification, counted the same day):

| Directory | ES2015 files | Include `testTypedArray.js` |
| --- | --- | --- |
| `built-ins/TypedArray` | 679 | 675 |
| `built-ins/TypedArrayConstructors` | 316 | 229 |
| `built-ins/DataView` | 378 | 0 |
| `built-ins/ArrayBuffer` | 80 | 5 |

`testTypedArray.js` needs, before its first test runs: `Object.getPrototypeOf` (open PR #7996), `Symbol.iterator`,
`Array.from`, a read of `ArrayBuffer.prototype.resize` and all eleven TypedArray constructors as values. None of
those is on the Prepared path today, so a TypedArray mechanism would yield nothing measurable until they are. The
458 DataView and ArrayBuffer files need only the two constructors, and 314 of them test a DataView accessor.
That decided the order: buffers and DataView first, TypedArrays after the harness gate.

Ownership: #7274 (`in-progress`, lane c-r12, no open PR on 2026-12-09) plans the same surface for the ordinary
pipeline, as adapters over the legacy native providers. That design does not reach the Prepared path, which shares
neither the selector nor the codegen-backed resolver. This issue builds the surface in the Prepared realm instead
and reuses #7274's storage decision: bytes in a native `i8` array, never a host object.

## Implementation Plan

Target structure, each piece beside its sibling family (Date, RegExp):

- **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): one `buffer` family with the constructors
  `ArrayBuffer` and `DataView`, their prototypes, four getters and DataView's sixteen accessors, generated from
  `DATA_VIEW_ELEMENTS`. Members the realm does not model (`slice`, `resize`, `isView`, the BigInt and Float16
  accessors, …) are keys only, so reading and calling one ends at the run-time abort. Brands `arrayBuffer` and
  `dataView` in `REALM_BRAND`.
- **Storage** (`src/runtime/wasmgc/values/realm-buffer-bodies.ts`, new): one carrier `$RealmBuffer`, a subtype of the
  ordinary object, with the bytes, the viewed buffer, the byte offset and the byte length. An ArrayBuffer and a
  DataView differ by brand only. The bodies own every step on the internal slots and throw the RangeErrors.
- **Contracts** (`manifest.ts`, `ordinary-object-callables.ts`): six `js.object.*` rows — `to-index`,
  `create-array-buffer`, `create-data-view`, `data-view-length`, `data-view-get`, `data-view-set`. The last two take
  the element as a selector, so sixteen accessors share two bodies.
- **Backend** (`src/backend/wasmgc/resources/native-realm-buffers.ts`, new): reserves and fills the family, like
  `native-realm-arrays.ts`. The RangeError maker is shared with arrays (`realmRangeError`, extracted).
- **IR** (`src/ir/program/dynamic-buffer.ts`, new): the steps that can run the program's code, in specification
  order — ToNumber of an index, a length or a value, ToBoolean of `littleEndian`, RequireInternalSlot — then one
  contract call. Construction joins `realmConstruction` (extracted from `legalizeDynamicValues`, which was at its
  size limit); the accessors are identity rungs in `heldBuiltinRungs`.
- **Tag**: a buffer's `@@toStringTag` is answered from its prototype (`dynamic-object-tag.ts`, an `inherited` row),
  in `Object.prototype.toString` and in ToPrimitive.

Reuse: the realm object carrier, brand test (`js.object.has-brand`), kind chain, identity rungs and getter
algorithms. No new mechanism for dispatch, properties or errors.

Refused by name, never silent:

- A TypedArray constructor: compile error `unknown class "Int8Array"`.
- `new ArrayBuffer(n, options)`: run-time abort "ArrayBuffer options (a resizable buffer)".
- An unmodelled member (`slice`, `resize`, `transfer`, `isView`, `getBigInt64`, `getFloat16`, …): run-time abort.
- Detaching: the harness's `$DETACHBUFFER` needs `structuredClone`, which is not on this path.

Acceptance:

- Correctness: `tests/issue-7932-prepared-arraybuffer-dataview.test.ts` agrees with Node on construction, getters,
  all eight element types in both byte orders, conversion order, integer wrap-around, and the RangeError and
  TypeError cases; it checks the three refusals above.
- No ES5 or ES2015 pass is lost.
- Code quality: one carrier and two accessor bodies for sixteen methods; no per-method copy; every new module beside
  its sibling and under the size budgets without a grant.

## Adversarial review (fresh context, 2026-12-09)

REVIEW_PLACEHOLDER

## Result

RESULT_PLACEHOLDER
