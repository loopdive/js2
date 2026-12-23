---
id: 8692
title: "Prepared: resizable ArrayBuffers and views that follow their length (ES2024)"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: resizable-arraybuffer
es_edition: ES2024
goal: ir-full-coverage
depends_on: [8571, 8511]
related: [7932, 7978, 8168, 8365, 8402, 8571]
assignee: "ttraenkler/array-buffer-resize"
---

# #8692 — Resizable ArrayBuffers

## Problem

`new ArrayBuffer(length, { maxByteLength })` stops at a named abort on the Prepared path, and
`ArrayBuffer.prototype.resize` is absent. 31 of the files of `built-ins/ArrayBuffer` and `built-ins/DataView` that
still fail after #8571 need the option (2026-12-22, head f984711b69).

test262's `harness/testTypedArray.js` tests for `ArrayBuffer.prototype.resize`. Once it exists, the harness runs every
TypedArray file over resizable, grown and shrunk buffers too. So the TypedArrays have to be right in the same change.
The harness also calls `Math.floor` for a grown buffer, in programs that write by unknown keys. There the call reads
`Math.floor` as a value, which the realm can call since #8511 only. So this change lands after that one.

## Implementation Plan

**Model.** A resizable buffer allocates its byte array at the maximum length. `resize` moves only the byte length, and
clears the bytes it gives up. So a view keeps the byte array it captured when it was made. The maximum is the length
of that array, and the buffer's otherwise unused element slot says that it is resizable. A view that follows the length
holds a negative byte length.

**Cost for other programs.** A view asks for its live window only in a program that can make a resizable buffer: one
that has a string containing `maxByteLength`, or uses the name for anything but the read of a member
(`ProgramObjects.resizableBuffers`). Every other program keeps its reads of the slots.
Without that, an options object keeps today's named abort.

**Structure**

| Part | Module | Reuses |
| --- | --- | --- |
| Names and contracts | `runtime/contracts/realm-buffer-family.ts` | the family's tables |
| The option, `resize`, the third argument of a transfer | `ir/program/dynamic-buffer.ts` | `toIndex`, `getNamed`, `requireReceiverBrand`; one `optionalIndex` for option and transfer |
| Creation, `resize`, the live window | new `realm-buffer-resize-bodies.ts` | the helpers of `realm-buffer-bodies.ts` |
| Bounds and lengths of a view | `viewOutOfBounds` (was `viewDetached`) and `viewLength`, asked by every reader | the readers stay as they are |
| `slice`, `subarray`, `copyWithin` after a resize | new `dynamic-typed-array-resize.ts` | the methods' own steps |

**Acceptance**

- The 31 files pass, and no file of `built-ins/ArrayBuffer`, `built-ins/DataView` or a sample of
  `built-ins/TypedArray` that passes on the base fails.
- The proving programs keep their bytes.
- Quality: no second copy of a view's bounds check, no branch for resizable buffers in a program that cannot make one.

## Result

Measured on 2026-12-23 with `scripts/ir-census/prepared-census.mts` and the real harness. Head: the first 87 files at
32337ea1d1, the other 26 at cabb558551, which adds the merge of PR 8561 and a test. "Before" is main e5731fa4c2.

| Files | Pass |
| --- | --- |
| 43 of `built-ins/ArrayBuffer` and `built-ins/DataView` that use resizable buffers and failed after #8571 | 34 |
| 40 others that use resizable buffers, picked at random from 265 (Array, TypedArray, Object, `language`), none passed | 9 |
| 30 that passed before this change, 20 of them with test262's TypedArray harness, which now runs over resizable buffers too | 30 |

An earlier head with #8511 (47f61bc8bf) ran 70 of such passing files, and all pass.

- `scripts/prepared-byte-identity.mts`: the same output for all 805 proving programs, base 7dfc463098 (#8571 with
  #8511) against 32337ea1d1.
- A program that uses a buffer and does not name `resize` or `maxByteLength` grows by 65 to 69 bytes: the name `resize`
  and its comparison in the two functions that look for a property the realm does not hold. Without it a computed read
  of `resize` would answer `undefined`. The code that reads and writes a view is the same.
- A program that calls `transfer` grows by 142 bytes. One that names a property `resize` of its own beside a computed
  read and a buffer grows by 6 kB, as it holds the method.

**What stops the other files**

- 25 of the 40 at `new Function(...)` in test262's `resizableArrayBufferUtils.js`, which 188 files include.
- 6 at a built-in constructor called for another `new.target` (#8593).
- 2 at DataView's BigInt methods, the next step.
- 3 at block functions in a loop, 2 at a captured variable without a cell, 1 at `findLast`, 1 at the own keys of a
  TypedArray.

**Limits**

- The byte array has the maximum length from the start, so a large `maxByteLength` costs its memory at once.
- A length above 2^30 - 2^16 is a RangeError, since an engine allocates no longer byte array (#8741).
- An options object whose key `maxByteLength` is put together at run time stops at the named abort.
- `Object.freeze`, `seal`, `isFrozen` and `isSealed` of a TypedArray stop at a named abort, as before.
- A computed call of a method the realm does not hold (`buffer["res" + "ize"](1)`) is refused by name.

## After the review

The review at c54609b86c found four errors, all fixed with tests:

- `compile()` threw for a program that names `maxByteLength` (in a comment, say), calls `subarray` and makes no
  resizable buffer. The front end and the backend each decided on their own whether such a buffer can exist. Now the
  front end alone decides, from the syntax: a string that contains the name, or any use of the name but the read of a
  member. The backend reserves the contracts that the program calls.
- `setFromHex`, `setFromBase64`, `toHex` and `toBase64` read the byte length slot, which is negative in a view that
  follows its buffer. They ask `viewLength` now.
- `set` from an array-like read the target's length after the source's `length`, not before it (§23.2.3.26.2). A getter
  that detaches a fixed buffer was wrong in the same way.
- `preventExtensions` of a TypedArray on a resizable buffer succeeded. It is `false`, or the TypeError (§10.4.5.1).

A Proxy as the options object works too: ArrayBuffer and Uint8Array's text methods share one reader of an option.

**Reads of the byte length slot of a view.** All of `src/runtime` and `src/backend` was searched. Beside the two of the
text methods, what remains is: `viewLength` itself, in programs without resizable buffers; the function of the live
window and the test whether a view follows its buffer; and DataView's constructor, which narrows the view it just made.
Every other read is of a buffer's own length.

**Measured again** on 2026-12-23 at b60687e7fc:

- 50 files that passed on main e5731fa4c2, on the paths these fixes touch: all pass.
- 12 files with resizable buffers: 8 pass. The others need a built-in as the target of `Reflect.construct`, DataView's
  BigInt methods, and immutable buffers (2).
- The two staging files `preventExtensions-variable-length-typed-arrays.js` stop at `Function(...)` in the harness.
  Their part on ArrayBuffers passes with subclasses written out, for 11 constructors. The other part needs a growable
  SharedArrayBuffer.
- 803 of the 805 proving programs have the same output as on 201b98265a (#8571). The other two differ by #8511, which
  that base does not have: on 201b98265a with dd278635a3 merged in they are the same.
