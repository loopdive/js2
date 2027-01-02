---
id: 10336
title: "Preserve RegExp cursors, typed array views and own keys across Wasm exports"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: correctness
parent: 10339
related: [8932, 9216, 9346, 9952]
assignee: "ttraenkler/codex-bridge"
---

# Preserve RegExp cursors, typed array views and own keys across Wasm exports

## Problem

The 28 December review at `d06378f37a` found the same seven mismatches on both standalone and linear
with the public compiler API and the generated loader. A global `/a/g` whose `lastIndex` is 1 matches
`"a"` across an export. Its cursor is 0 on entry and on return. Two separate views over the same
two bytes see different values after a write, and a view starting at byte 1 starts at 0. Returning a
view with its parent also loses their shared storage. A JSON record with its own `__proto__` key
throws a Wasm exception.

## Implementation Plan

- Check the reproductions against the latest source with Node as a control.
- In `src/runtime/value-bridge.ts` preserve each cursor and reuse the per-call identity maps for
  buffers as well as views. Reconstruct each typed view from its copied buffer, byte offset and
  length. Never let a guest write reach the caller's original buffer.
- In `src/value-bridge-helpers.ts` generate matching guest operations only where the corresponding
  built-in can cross. Define own data properties on records without invoking a prototype setter.
  Reuse the bridge's readers and value conversions and remove redundant builders.
- Exercise both directions and both targets in a regression test. Check fresh and nonzero cursors,
  distinct and repeated views, offsets and writes, an ordinary object, and the JSON key.
- Recheck the existing bridge tests and source budgets. Avoid adding a second bridge or a second
  list of typed array names.

### Measured design choices

The first prototype passed 14/14 previously mismatching observations. Always adding the full
`Object.defineProperty` implementation increased a one-export identity module from 144,467 to
200,158 bytes. Route the bridge's own record write in `src/ir/realm/compiler-calls.ts` through
`emitDefineDataProperty` with `FULL_DATA_DESCRIPTOR`, the operation that object literals use.
Keep the reserved name in `src/shared/contracts/value-bridge-abi.ts`. Restrict it to generated
code. The helper's parameters are a fresh ordinary object, a string and a bridged value.
Retain tests of the generated writes and the prototype proof. Group the typed view readers
with the builders to avoid searching the source twice. Measure byte and float transfers as
well as the simpler record module against the untouched revision.

## Verification

The public API repro on ea111ca3a8317f differed from Node in 7 of 12 observations on each
target. With the change, all 24 agree. The regression cases in `tests/value-bridge-presence.test.ts`
also exercise sticky matching, independent copies, repeated and overlapping views, mixed element
sizes, aligned and odd byte lengths, and the property descriptor of the JSON key. Extra local
cases preserved a NaN payload, a zero-length trailing view and a self-referencing own key.

The generated setter already has a compiler-reserved name. Lowering its call directly avoids a
second shim. The standalone identity module grew from 144,467 to 144,475 bytes. The one naming
both Uint8Array and Float64Array went from 196,826 to 196,604. Time for 60 calls with a three-field
record was 0.38 to 0.32 ms, with 256 bytes 12.38 to 1.68 ms, and with 256 doubles 6.39 to 2.91 ms
(Node 25.9.0, medians of eleven alternating warmed batches). A view into a much larger buffer
necessarily copies more bytes to make the backing store and other views observable.

An older guest lacks the dedicated RegExp writer. Its ordinary setter still updates an existing
`lastIndex` field. A module built from ea111ca3a8317f with the new runtime returned cursors 0, 1, 2,
negative zero and the string "1" and matched from the supplied cursor.
