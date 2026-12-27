---
id: 10210
title: "Storage of receiver and module fields on Wasm code in columns"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10173, 10196]
related: [9375, 9963, 10173, 10196]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10210 — Storage of receiver and module fields on code in columns

Fourteenth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

The second half of `lowerReads` gives the private views of receivers and modules their storage:
`lowerReceiverFieldStorage` with `specializeReceiverOwnWrites`, `lowerModuleFieldStorage` with `moduleObjects`, and
`installNestedProof`. The three steps take instruction objects, and five maps know instructions by their object: keys of
descriptor writes, tests and stores of a field's owner, and both loads of a comparison.

## Implementation Plan

- The program goes into columns behind `lowerBoundFieldReads`, three steps earlier.
- What a map knew becomes a field of the instruction where the code alone does not say it: `writtenKey` of
  `record.set`, and `ownerGuard` of the `local.get` that begins a test of an owner.
- What the code does say is read from it: the store of an owner (`sameCode` with the code that was written) and the
  comparison of a module field (`fieldComparison`).
- `private-view-indices.ts` takes the search for reachable cells out of `receiver-field-storage.ts`. It looks for the
  accesses and calls once, not once per question.
- `calleeIn` and `rowCallMatcher`, and two functions `withNested`, become one each.
- Acceptance: same bytes, no slower. Quality: none of these steps keeps a map by instruction object.

## State (2026-12-27, paused)

Written and complete as a step: Acorn, the 805 programs and 28 builds for linear memory and with host services keep
their bytes against main b16cd780a, and the 86 tests of these steps pass. The last rewrite of `viewRewriter` came after
the 805 programs were compared. Still to do: that comparison once more, a comparison with random modules, a review, a
pull request. Marked loads of a local are kept rows, so `shared-locals.ts` asks for `code.operation(row)`.

Next after it: `lowerBoundFieldReads`, `inlineBoundFieldTests` and `lowerNestedReceiverReads`, the first half of
`lowerReads`.
