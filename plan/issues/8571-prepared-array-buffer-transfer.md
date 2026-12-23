---
id: 8571
title: "Prepared: transfer, detached, maxByteLength and resizable of a fixed-length ArrayBuffer (ES2024)"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: arraybuffer-transfer
es_edition: ES2024
goal: ir-full-coverage
related: [7932, 7978, 8168, 8365, 8419]
assignee: "ttraenkler/array-buffer-transfer"
loc-budget-allow:
  # 2026-12-22: the rows of two methods and three getters, and their selectors, belong in the one catalog table.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8571 — ArrayBuffer.prototype.transfer and the getters of a buffer's state

## Problem

339 of the 782 test262 files in `built-ins/ArrayBuffer` and `built-ins/DataView` do not pass on the Prepared path
(main e5731fa4c2, 2026-12-22, `TEST262_COMPILER_PATH=ir`, standalone). 92 of them stop at a named abort because the
realm lists `transfer`, `transferToFixedLength`, `detached`, `maxByteLength` and `resizable` of
%ArrayBuffer.prototype% as properties it does not model.

## Implementation Plan

This is the first of three steps. It covers buffers of a fixed length, the only ones the realm makes. The second step
adds the `maxByteLength` option, `resize` and views that follow the length. The third takes what is left of DataView.

**How a view reads the length today.** A buffer, a DataView and a TypedArray are one carrier with five slots: the
byte array, the viewed buffer, and the byte offset, byte length and element type of the window (#7932, #7978). A view
takes the byte array and its window when it is made. Before each access it asks its buffer whether the byte array is
still there (#8168). So a transfer needs no change in any view: it clears the old buffer's slots, as
DetachArrayBuffer does.

**Structure**

| Part | Module | Reuses |
| --- | --- | --- |
| Names, contract, getter ids | `runtime/contracts/realm-buffer-family.ts` | the family's tables |
| Catalog rows | `bufferRows` in `native-realm-catalog.ts`, with a list of getters held by name | the rows of `slice` and `byteLength` |
| Holding a member only where the program names it | `bufferFamily`, `pinnedMembers` in `native-realm-requirements.ts` | what `slice` does |
| ToIndex of the new length | `bufferTransfer` in `ir/program/dynamic-buffer.ts` | `toIndex`, `unlessUndefined`, `requireReceiverBrand` |
| ArrayBufferCopyAndDetach (§25.1.3.6) | `realm-buffer-bodies.ts` | the detach steps, now shared with `$262.detachArrayBuffer` |
| The getters | `buildBufferGetterDefinition`, one more slot kind each | the getters of `byteLength` |
| What a realm reserves | `reserveNativeRealmBuffers` reads the held catalog ids, instead of one flag per feature | |

`transfer()` to an unchanged length moves the byte array. Another length copies it.

**Acceptance**

- The `transfer`, `transferToFixedLength`, `detached`, `maxByteLength` and `resizable` files that need neither a
  resizable nor an immutable buffer pass, and no file that passes on the base fails.
- A program that names none of the five members keeps its bytes.
- Quality: both methods share one lowering and one body, the getters share one builder, and no view body changes.

## Result

Measured on 2026-12-22 with `scripts/ir-census/prepared-census.mts` and the real harness. Head f984711b69, base
a5bd8aaf1f: PR 8529 (ca51a273bb) merged with main 1fe6d49b91, without this change.

- 344 files were run on the head: all 221 of `built-ins/ArrayBuffer` and the 123 of `built-ins/DataView` that did not
  pass on main e5731fa4c2 and do not name BigInt. 178 pass. None that passed on e5731fa4c2 fails.
- 104 of those 178 did not pass on e5731fa4c2. Run on the base, 64 of the 104 fail and 40 pass. So 64 are this
  change's: `transfer`, `transferToFixedLength`, `detached`, `maxByteLength` and `resizable`.
- Control set: 90 files that passed on e5731fa4c2, from DataView, TypedArray, Uint8Array, Object, Array, Promise and
  `language`. 88 pass, 2 are negative tests the census skips.
- `scripts/prepared-byte-identity.mts`: the output for all 805 proving programs is the same on base and head (748
  compile). So are five small programs with buffers, views, or own properties called `transfer` or `detached`. A
  program with a SharedArrayBuffer keeps its size; three bytes differ, the numbers of three selectors that now come
  after the five new ones. Repeated at 9e3abb7842, after the selectors moved beside their family. The census ran before
  that move.

Repeated on 2026-12-23 at 02d868f46f, after the private slots of PR 8494 had landed and the buffer bodies read them by
name. Base: PR 8529 (9693e0d768) merged with main 4d55a254a3.

- The 64 files and 40 others picked at random from the ones that passed before: all 104 pass. The base was not run again
  in full: 18 of the 64 ran there and failed.
- The output for the 805 proving programs is the same on base and head, and so are six small programs. The one with a
  SharedArrayBuffer is now among them, as its selectors stand before these.
- The later merge of PR 8529 (489f645c82) into the branch got the typecheck, the gates and the changed tests, no new
  census. That merge brought #8547, which lists the members the catalog leaves out. Five of them are this change's
  catalog rows, so they left that list. The own keys of ArrayBuffer.prototype agree with node in the test of #8547.

**After the review of 2026-12-23**

- A buffer the program does not make itself (`new Uint8Array(2).buffer.detached`) trapped: the family of the TypedArrays
  brought the buffers' base, not their pinned members. Now `brought` names a family, and its base and its pinned members
  come with it. A program pins the members its keys name where it creates an ArrayBuffer or reads a view's `buffer`
  (`yieldsBuffer`). The tests of this neither create an ArrayBuffer nor print: `console.log` names
  ArrayBuffer.prototype, which hid the gap.
- `Reflect.get(buffer, "resizable")` trapped for every buffer. `computedAccess` converted the literal key at run time, so
  the requirement analysis never saw it. Now it keeps a literal key visible, as `toPropertyKey` does.
- `copyWithin` threw for a buffer its arguments detached although no element was left to copy. Its copy and the check of
  `slice` now share one guard (`whereAny`).
- Measured at ae210276ff, base PR 8529 (d6ba3b234d) merged with main 066892b20c. The 64 files pass. So do 75 files that
  passed on e5731fa4c2: all 33 of Reflect's `get`, `set` and `deleteProperty`, all 7 of `copyWithin`, 15 of `slice`,
  `subarray` and `set`, and 20 others. The 805 proving programs have the same output on both. A program that calls
  `copyWithin` grows by 28 bytes.

**Left for the next steps**

- 31 files need the `maxByteLength` option of the constructor, and the files of `resize` need the method. The plan: a
  resizable buffer allocates its bytes at the maximum length, so a view keeps its byte array and only the byte length
  moves. `ArrayBuffer.prototype.resize` stays absent until the views are right, because test262's TypedArray harness
  tests for it and then runs every TypedArray file over resizable buffers.
- The immutable buffers (`transferToImmutable`, `sliceToImmutable`, `immutable`) are ES2027.
- `getFloat16` and `setFloat16` are PR 8449. BigInt literals are PR 8397.
