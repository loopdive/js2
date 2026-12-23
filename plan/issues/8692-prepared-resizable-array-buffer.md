---
id: 8692
title: "Prepared: resizable ArrayBuffers and views that follow their length (ES2024)"
status: in-progress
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
that spells `maxByteLength` (`ProgramObjects.resizableBuffers`). Every other program keeps its reads of the slots.
Without the spelling, an options object keeps today's named abort.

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
