---
id: 8168
title: "Prepared: detached buffers through the Test262 host hook, and ArrayBuffer.isView"
status: done
completed: 2026-12-19
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
related: [7932, 7978, 8070, 8098, 8120, 8157]
# 2026-12-19 (#8168): +9 lines: ArrayBuffer.isView's catalog row (its Method, its native-member entry, the appended
# selector) and `bufferRows` taking a constructor's statics, which folds %TypedArray%'s hand-written statics rows into
# the same parameter; every algorithm lives in src/ir/program/ and the bodies in src/runtime/wasmgc/values/.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8168 — detached buffers and ArrayBuffer.isView on the Prepared path

## Problem

Measured 2026-12-19 on main ab39d8638 (`/home/user/wt-base`), Prepared census (`scripts/ir-census/prepared-census.mts
--harness real`), on a 298-file ES2015 subset: every ES2015 file under `built-ins/ArrayBuffer`, every second one under
`built-ins/DataView`, and every second `built-ins/TypedArray/prototype/*/{detached-buffer,prop-desc}.js`. 185 pass.
The not-passing files by first refusal:

| Bucket | Files | Cause |
| --- | --- | --- |
| `[object WebAssembly.Exception]` | 39 | The harness's `$DETACHBUFFER` did nothing: the assertion's own Test262Error escaped |
| `unmodelled:%ArrayBuffer.prototype%` | 33 | `ArrayBuffer.prototype.slice` (30) and `verifyProperty` on an identity-only prototype (3) |
| `ArrayBuffer.isView` has no Prepared intrinsic | 14 | `isView` is not a held static |
| `unmodelled:%TypedArray.prototype%` / `%DataView.prototype%` / `%ArrayBuffer%` | 14 | `verifyProperty` on identity-only rows |
| other | 13 | `.bind` on a closure, `Reflect.construct`, class `extends`, `@@toStringTag` |

The `WebAssembly.Exception` is not a trap: it is the program's own exception tag carrying the harness's Test262Error
("Expected a TypeError to be thrown"). On a host without `structuredClone` the Test262 host hook
(`scripts/test262-fyi-runtime.js`, `$262.detachArrayBuffer`) writes the marker `buffer.__detached__ = true`, which the
legacy standalone path reads as DetachArrayBuffer (`tryCompileStandaloneDetachedWrite`). The Prepared path wrote an
ordinary property, so no buffer was ever detached. 125 ES2015 files under `built-ins/{ArrayBuffer,DataView,TypedArray*}`
call `$DETACHBUFFER`.

## Implementation Plan

Target structure, each piece beside its siblings of #7932 / #7978:

- **Storage** (`realm-buffer-bodies.ts`, `native-realm-buffers.ts`): `[[ArrayBufferData]]` becomes a mutable nullable
  field. DetachArrayBuffer (§25.1.3.5) clears it and sets the byte length to 0. A view keeps its own reference to the
  bytes and reads IsDetachedBuffer through its `[[ViewedArrayBuffer]]` (`viewDetached`), so no view needs to be found.
- **Contracts** (`realm-buffer-family.ts`, `manifest.ts`, `ordinary-object-callables.ts`): `js.object.detach-array-buffer`
  (of an object that is an ArrayBuffer) and `js.object.typed-array-out-of-bounds` (IsTypedArrayOutOfBounds; a detached
  buffer is the realm's only out-of-bounds state, no buffer is resizable).
- **Bodies**: DataView's get/set throw the TypeError after the IR's conversions and before the RangeError
  (§25.3.1.5 steps 9-11); `new DataView` on a detached buffer and a TypedArray's window on one throw it; DataView's
  `byteLength`/`byteOffset` throw, a TypedArray's `length`/`byteLength`/`byteOffset` answer 0, an element is invalid
  (IsValidIntegerIndex), so a read is `undefined` and a write is ignored; `typed-array-count` answers 0.
- **Host entry**: the Test262 hook calls the private entry `__js2wasm_detach_array_buffer(buffer)` (a name no program
  binds, in the shape of `__js2wasm_global_script_eval`) where the host has no `structuredClone`, and writes the legacy
  marker only where the call is a ReferenceError (the legacy pipeline). The front end writes the call as the helper call
  of the same name (`lowerHostDetachCall`, `function-object-lowering.ts`); the legalization writes DetachArrayBuffer
  (`hostDetachArrayBuffer`, `dynamic-buffer.ts`), nothing in a program without the buffers. `buf.__detached__ = x` stays
  an ordinary property on the Prepared path.
- **IR**: ValidateTypedArray (`validateTypedArray`) and an array iterator's
  length read over a TypedArray (`iteratedLength`) add the TypeError (`requireInBounds`, beside `arrayLength`). `set`
  and `subarray` take RequireInternalSlot only (`requireTypedArray`), as the specification tests the bounds after their
  conversions; `fill` tests them after its conversions, `slice` after its species creation where the count is not 0
  (§23.2.3.9, §23.2.3.27). A TypedArray's callback methods visit every index without HasProperty (`Elements.dense`), so an element
  past a detach in the callback is visited as `undefined`, as in V8.
- **isView** (§25.1.5.1): a static of the ArrayBuffer row (`bufferRows` builds each buffer constructor from its length,
  requirements and statics, one source for its identity-only keys and its member rows; %TypedArray%'s `from`/`of` move
  to the same field instead of their hand-written rows), its selector appended; the IR
  rung `isView` shares IsArray's algorithm (`argumentBranded`: the brand test of the first argument), with the DataView
  and TypedArray brands as one mask.

Reuse: the brand test, identity rungs, the realm TypeError helpers, the getter bodies. No new IR instruction kind, no
new module.

Acceptance:

- Correctness: `tests/issue-8168-ir-arraybuffer-dataview-gaps.test.ts` agrees with Node (which detaches through
  `structuredClone`) on DataView and TypedArray after a detach, the order of conversions and errors, `set`, `subarray`,
  `slice` and `fill` (the bounds after their conversions), a detach during `forEach` and `reduce`, the marker as an
  ordinary property (of a buffer too, also by a computed key), and `isView`.
- No ES5 pass lost on the 1,200-file sample; Prepared proving programs byte-identical.
- Code quality: no new module; one helper per check (`viewDetached`, `detachedTypeErrorWhere`, `requireInBounds`); the
  detach a private host entry, not a property name; one detached-buffer message (`DETACHED_BUFFER_MESSAGE`); IsArray and isView one parameterised algorithm; %TypedArray%'s statics folded into
  the shared `bufferRows`.

## Result

Census (Prepared, standalone, `--harness real`, 2026-12-19), base main ab39d8638 (`/home/user/wt-base`) vs this branch
after the review fixes and the merge of main f9ceb4379, same files:

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| Lane subset (above) | 298 | 185 | 248 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, base `w13/s5-base.jsonl`) | 1,200 | 991 | 1,016 | 0 |

The branch numbers include what main gained between ab39d8638 and f9ceb4379 (before the merge: 238 and 1,000). All 39
detach files and 13 of the 14 `isView` files pass; `isView/prop-desc.js` still needs `verifyProperty` on an
identity-only constructor. Prepared proving programs (`scripts/prepared-byte-identity.mts`, 805 programs): identical on
main f9ceb4379 and the branch. The legacy standalone pipeline, with the changed Test262 runtime: the same verdict on
main and the branch for 93 files (the 53 subset files that detach and 40 ES5 sample files).

Adversarial review (fresh context): FIX-FIRST, resolved in this PR: the property name `__detached__` no longer
detaches (a private host entry does); `slice`/`fill` test the bounds after their conversions; one detached-buffer
message; one source for a buffer constructor's statics; the detach contract has no result; `typed-array-count`'s 0
explained. Pre-existing aborts it found (own keys of a TypedArray, its `toString`, an inline `{valueOf}` argument) are
#8174.

Not done, next slices:

- `ArrayBuffer.prototype.slice` with SpeciesConstructor (30 subset files, ~32 in the edition).
- `verifyProperty` (own descriptors, delete, redefine) on the identity-only buffer rows (`%ArrayBuffer%`,
  `%ArrayBuffer.prototype%`, `%DataView.prototype%`, `%TypedArray.prototype%`): 18 subset files.
- `ArrayBuffer.prototype.detached` / `transfer` (ES2024) stay unmodelled keys.

Known order deviation, both a TypeError: `set` with no argument throws ToObject's TypeError before the receiver's
bounds test.

Test: `tests/issue-8168-ir-arraybuffer-dataview-gaps.test.ts`.
