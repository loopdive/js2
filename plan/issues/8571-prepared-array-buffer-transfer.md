---
id: 8571
title: "Prepared: transfer, detached, maxByteLength and resizable of a fixed-length ArrayBuffer (ES2024)"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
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
