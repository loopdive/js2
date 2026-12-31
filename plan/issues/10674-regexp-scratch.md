---
id: 10674
title: Reuse the capture bounds of small built-in RegExp searches
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: runtime
goal: performance
related: [7845, 9965, 10587, 10664]
assignee: ttraenkler/codex-astra-regexp-scratch
---

## Implementation Plan

A built-in search allocates an array of word offsets even on a miss.
Reserve a bounded array with the realm in native-realm-regexp.ts.
Use it between argument conversion and result construction, where
the built-in calls no user code. The returned array, indices and named
groups own their values. Keep the actual slot count as the search limit.

Move the choice of capture storage into regexp-test-body.ts. Preserve
the empty array for an indexed Boolean test. Allocate a private array
when group bounds and progress slots exceed the shared capacity.

Reuse matcherField for both program and flag reads. Remove the capture
allocation callback so the choice of storage has one owner.

## Acceptance

- Keep storage selection local to the search and reduce production lines.
- Inspect the selected storage for indexed tests and ordinary searches
  above and below the limit.
- Test alternating patterns, absent captures, earlier results, nested
  assertions, replacement and observable conversions on both memory models.
- Compare complete programs using all three targets from the same IR.
  Verify both answers and measure both invocations in each process.

## Verification

Type checking passed. The two focused runs covered 82 and 178 tests.
An additional 572 searches retained every result and read them back
in reverse order. All three targets agreed with the reference.

In 20 paired runs, the document renderer took 309 instead of 315 ms
warm natively, 417.5 instead of 424.5 ms on linear memory and 459
instead of 463.5 ms on WasmGC. Including startup the linear median
rose by 1 ms. The parser control stayed at 156 ms natively. With
training, the renderer improved from 246 to 242 ms and the parser
moved from 118 to 119 ms. Both answers matched in all 400 processes.

Storage selection now belongs to the built-in search. Removing the
callback and sharing the field reader cut six production lines.
