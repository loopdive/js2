---
id: 8929
title: "IR: growable SharedArrayBuffer (`maxByteLength`, `growable`, `grow`)"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: SharedArrayBuffer
es_edition: ES2024
goal: ir-full-coverage
# 2026-12-24: +5 lines of catalog data, the row of `grow` and its place in the shared buffers' rows; the catalog is one
# table by design, and `BUFFER_UNMODELLED` went from it.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
related: [8365, 8571, 8692]
assignee: "ttraenkler/claude-es2022"
origin: "Project lead, 2026-12-24: push the test262 score of ES2020 and ES2022"
---

# #8929 — Growable SharedArrayBuffer

## Problem

The Prepared path has resizable ArrayBuffers (#8692) but only shared buffers of a fixed length (#8365): an options
object with `maxByteLength` is the named abort, the `maxByteLength` and `growable` getters are unmodelled, and `grow`
is absent. 42 files under `built-ins/SharedArrayBuffer` fail for it in the IR result of `cbb0964c`; test262 tags them
ES2020 by their `SharedArrayBuffer` feature.

## Implementation Plan

A shared buffer is on the ArrayBuffer's carrier, so the #8692 mechanism is parameterised by the buffer; there is no
second one.

- `realm-buffer-family.ts`: the resize method, the named getters and the creating contract become tables by
  constructor (`BUFFER_RESIZE_METHODS`, `NAMED_BUFFER_ACCESSORS`, `VARYING_BUFFER_CREATION`). `BUFFER_UNMODELLED` has no
  entry left and goes.
- `dynamic-buffer.ts`: `varyingBuffer` and `bufferResize` read `BYTE_BUFFERS[name]`; the rung and the getters follow the
  same tables.
- `realm-buffer-resize-bodies.ts`: creation takes the buffer's kind. `grow` is the one new body: the RangeError below
  the current length as well as past the maximum, and no detachment.
- IsTypedArrayFixedLength (§10.4.5.2 step 3): a view with a length of its own on a growable shared buffer is of a fixed
  length, unlike one on a resizable ArrayBuffer.

### Acceptance criteria

- The 42 files pass; no file of ArrayBuffer, SharedArrayBuffer, DataView, TypedArray or Atomics is lost.
- A program without a shared buffer compiles to the same functions. The selectors of catalog members after the shared
  buffers' rows move by three, as the catalog allows for any but the first ones.
- Quality: no arm that repeats the ArrayBuffer's for the shared one.

## Result (2026-12-24)

All 42 files pass (each run alone on the IR path). The views, the errors and the order of conversions agree with node in
`tests/issue-8929-prepared-growable-shared-array-buffer.test.ts`. One answer is the specification's and not node's:
`preventExtensions` is false for a view that follows its buffer's length.

1,034 files on the IR path (all of ArrayBuffer, SharedArrayBuffer and DataView, a part of every eighth TypedArray and
TypedArrayConstructors file) against CI's run of `cbb0964c`: 49 more pass, none is lost.
