---
id: 7932
title: "Prepared IR path: ArrayBuffer and DataView over native byte storage (ES2015 §24.1, §24.2)"
status: done
assignee: ttraenkler/claude-es2015-typedarrays
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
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

## Adversarial review (2026-12-12)

No subagent tool was available in the finishing session, so the review was done by the finishing agent itself
against the diff and this plan, with Node-agreement probes run through the test262 worker. It is not a
fresh-context review; a second reviewer is welcome on the PR.

Probes (each a batch of sub-checks whose answer Node computed; "agrees" means the Prepared program produced the same
string):

| Probe | Sub-checks | Verdict |
| --- | --- | --- |
| Own properties, `Object.prototype.toString`, prototype and constructor identity, `in` / `hasOwnProperty` | 16 | agrees |
| Getter descriptors, assignment to a getter-only accessor, a getter read on the prototype itself (TypeError) | 9 | agrees |
| Floats: `-0`, NaN bytes, float32 rounding, overflow and underflow, the smallest double, integer wrap-around up to 2^64, `littleEndian` given as a string, a number or `null` | 27 | agrees |
| Constructor arguments: fractions, strings, `undefined`, `null`, NaN, 2^53, `Infinity`, an object with `valueOf`; every DataView offset and length error | 25 | agrees |
| Order of conversions against the RangeError and TypeError steps (logged `valueOf` calls) | 10 | agrees |
| `call` / `apply`, a detached method, a wrong receiver, a view window inside a larger buffer | 23 | agrees |

Findings:

1. **An object literal written directly as a constructor argument** (`new ArrayBuffer({ valueOf: … })`) is refused:
   the unit aborts by name ("a dynamic value flows into () => number without a conversion"). The same object held
   in a variable works. Not a miscompile; kept as a refusal, listed under "what remains".
2. **`new C[0](4)` with `C = [ArrayBuffer, DataView]`** (a constructor reached through a union-typed value) is a
   compile refusal by name. Kept.
3. **A getter taken off its descriptor and called** (`desc.get.call(buffer)`) aborts at run time in the realm's
   generic built-in caller. Main has the same gap for the RegExp getters
   (`built-ins/RegExp/prototype/toString/S15.10.6.4_A7.js` fails the same way on base and branch); it is not part
   of this family's mechanism. Kept.
4. **The allocation limit is 2^30 - 1 bytes** (a longer buffer is the allocation's RangeError, which §25.1.3.1
   allows). Node allocates more; no ES2015 test in the family depends on it.
5. Quality: one carrier, two accessor bodies for sixteen methods, the RangeError maker shared with arrays, no
   size-budget grant. `legalizeDynamicValues` shrank (its `realmConstruction` switch moved out to a module-level
   function). No duplicate found.

No miscompile was found: every probe either agrees with Node or is refused by name.

### Fresh-context review (2026-12-12, second pass)

A reviewer with fresh context read the diff and the plan and ran 100+ Node-agreement probes. Verdict: no miscompile;
ready after finding 1.

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | Quality: the six contracts' signatures were written in the backend (`native-realm-buffers.ts`) and in the IR declarations, and their names a third time in `native-realm-requirements.ts`. | Fixed. `BUFFER_CONTRACTS` in the realm catalog is the one list (beside `REGEXP_MATCH_CONTRACTS`); the requirements row and the backend read it. The backend reserves each function with the signature the IR declares (`irOrdinaryObjectCallableDeclaration`) and keeps only a body per contract. |
| 2 | Nit: `dataViewMethod` recovered the element by slicing the method name, with an unchecked cast. | Fixed. The catalog exports `DATA_VIEW_ACCESSES` (method → selector and whether it stores); `DATA_VIEW_METHODS` is its keys. |
| 3 | Nit: an absent `littleEndian` built `undefined`, then ToBoolean. | Fixed: a constant i32 0 (`i32Const`, moved out of the chain builders' closure, where `selectorCall` used it). |
| 4 | Nit: the getter body tests the carrier type, then casts it. | Rebutted. A single test needs `br_on_cast_fail`, which the `Instr` union does not have; adding an opcode for one getter is outside this change. |
| 5 | Nit: the comment on `REALM_BUFFER_LITERALS` claimed V8's messages for all. | Fixed: the comment names the two that are not V8's text (`index`, `receiver`). |
| 6 | Nit: a comment line over 120 columns in `realm-static-call.ts`. | Fixed. |
| 7 | Nit: `throw new Error` where siblings use `fail(...)`. | Rebutted. `fail` is a private function of two other modules; the nearest sibling, `native-realm-arrays.ts`, throws the same way. |

Also in this pass: `tests/issue-3518-native-realm-requirements.test.ts` gained the rows main added to the catalog
without updating it (`%String.prototype.search%` from #7969, the four case-conversion methods from #7972), so the
test fails on main b3af88fca and ecc7e2a6e; this PR changes that file, and the pre-push hook runs it.

## Result

Measured 2026-12-12 after the review fixes, base `origin/main` b3af88fca (clean worktree), branch 0b9c4c916 = that
base merged in. Local IR standalone runs (`TEST262_COMPILER_PATH=ir`, `tests/test262-chunk-dynamic.test.ts`), full
sets, on a shared box under load (1-minute load 15-30).

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| Lane subset: every ES2015 file naming `ArrayBuffer` or `DataView`, 300 of 466 evenly spaced | 300 | 0 | 133 | 0 |
| ES5 sample (`es5-700.txt`) | 700 | 607 | 607 | 0 |

The ES5 numbers include one re-run of the files that hit the compile timeout under load: 33 on base (first run 574,
all 33 pass alone) and 6 on the branch (first run 601, all 6 pass alone). The same 607 files pass on both. The six
branch re-runs ran after main ecc7e2a6e was merged in (it merged cleanly; the merge commit also shortens this
PR's rows in `native-source-objects.ts`, which main had brought to its size limit, and adds main's new String
rows to `tests/issue-3518`). In the lane subset 14 branch files timed out and were not re-run, so 133 is a lower
bound. The 1,000-file ES2015 sample was not re-run in this pass.

What the subset's 167 other files need (branch run): `Symbol` as a value (45), detaching through
`structuredClone` (41), a TypedArray constructor (15), `Reflect` in the harness's `isConstructor` (16), an
unmodelled member such as `slice` (15), `ArrayBuffer.isView` (6), a compile timeout under load (14), other (15).

The first measurement (before the review, base 90e6d1ed0, reduced samples because of load): 24 of 58 family files,
0 lost on 100 ES2015 and 117 ES5 sample files.

What remains in the family: the TypedArray constructors (995 ES2015 files, gated on the harness needing
`Symbol.iterator` and `Array.from`), `slice` with its species lookup, `isView`, detaching, and the two refusals
from the review.

Test: `tests/issue-7932-prepared-arraybuffer-dataview.test.ts`.
