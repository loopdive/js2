---
id: 9785
title: "Preserve capture storage through read-only RegExp assertions"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
---

# Preserve capture storage through read-only RegExp assertions

## Implementation Plan

On c8c426ab66720 the dynamic marked driver entered 859 nested RegExp
attempts over eleven documents. The largest assertion made 628 of them.
It checks alternatives without updating any capture or progress slot.

Use the existing Prepared pattern compiler's queue in
src/runtime/wasmgc/values/regexp-pattern-compiler/emit.ts. Mark a whole
assertion body only after checking every opcode through MATCH. Unknown
operations, nested assertions and capture writes keep the full path.
Reuse the existing recursive VM and its no-snapshot mode on both targets.
Test skipping the parent's pending frame spill independently. Preserve
the legacy emitter, the work budget and the direction of each assertion.
Keep one recursive call site and no new matching loop or host import.

Compare dynamic captures, backtracking and lastIndex with Node in
tests/issue-9736-regexp-frame-capture-storage.test.ts. Measure whole
marked runs with both module orders, V8 and direct Wasm. Count capture
copies separately from timing.

## Evidence and rejected alternatives

On c8c426ab66720 checking the first arm of a split up front eliminated
6,499 VM dispatches per eleven documents. Paired time increased 0.75%
on WasmGC and 3.15% on Linear. Deferring frame capture copies until the
first write changed times by +2.52% and −2.83%. Neither experiment is
part of this change.

On b9e4d8837a2f7 an instrumented copy of the WasmGC O4 driver recorded
859 assertion snapshots before and 22 after. Physical pushes dropped
from 5,123 to 3,878. Across all five capture copy sites, traffic fell
from 281,640 to 190,872 bytes. These counts cover eleven documents.
They do not measure retained heap.

Node 25.9.0, marked 18.0.2, O4, two processes with opposite module
order and 64 paired batches per backend. Median paired time fell
10.41% on Linear (64/64 faster) and 2.77% on WasmGC (41/64 faster,
order-sensitive). Module size rose 357 and 190 bytes respectively.
