---
id: 8452
title: "Reuse a checked group of live nested fields across receiver operations"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8430]
assignee: "ttraenkler/codex"
---

# Share nested field proofs across operations

## Evidence

On 22 December 2026 a binary experiment on 717ef31d5d732 checked five nested
fields twice per warm Acorn self-parse. The checked group was used 258,539
times. Six paired groups measured 7.842 ms versus 8.094 and 8.121 ms in
identical reference lanes, 75.950 ms direct and 4.198 ms native JS. That
prototype added a byte to every descriptor and cost about 66 kB of retained
heap per AST. Its offsets and binary indices are not reusable.

## Implementation Plan

- Derive the group from the existing nested receiver plan and the consumers
  in nested-receiver-fields.ts and chained-field-tests.ts. Publish a checked
  view only after the JS-free refill validates its owner, cells and predicates.
- Centralize invalidation in nested-field-proof.ts after receiver field storage
  selection. Reuse descriptorStoreKey to exclude provably unrelated payload
  assignments. Inspect aliases on unknown stores. No new descriptor field.
- Reuse the original slow arms and never repeat an effectful operation.
  Keep live values live. Decline unsupported storage. Preserve alias checks,
  getter behavior, deletion, replacement, reentry and descriptor transitions.
- Validate a required Prepared standalone build with unmodified Acorn,
  compare exact ASTs, tokens, public APIs and mutation controls, then measure
  paired warm parses, cold phases, module bytes and memory against the parent,
  direct Wasm and native V8. Check affected Test262 verdicts before release.
- Quality criterion: no name- or index-based application special cases, one
  producer for the group and one shared invalidation policy for every reader.

## Results on 2026-12-22

Six groups on Node 25.9.0 ran unchanged Acorn 8.16.0 on its own module
in ES2025 mode. Each group used 48 warmups and 35 balanced blocks with two
parses per lane. Two identical copies of 717ef31d5d732 provided controls.
The subsequent parent changes through d55050425a38f only update the inventory.

| Lane | Warm parse (ms) | First parse (ms) |
| --- | ---: | ---: |
| Shared proof | 7.835 | 72.363 |
| Parent | 8.097 | 71.054 |
| Parent copy | 8.002 | 71.215 |
| Binary prototype | 7.861 | 72.933 |
| Historical direct Wasm | 74.869 | 301.755 |
| Native V8 | 4.165 | 18.960 |

The median paired reduction against the two controls was 2.36% across
groups (1.94–2.89%). Paired speed was 0.527 times native V8. The new
standalone module has no imports and takes 2,370,752 bytes, up 2,623.
Retained heap was 5.478 MB per AST on both paths. Allocation was about
7.72 MB per parse on both. The compiler variant avoids widening descriptors.
A trap can retain the checked view until the next exported entry.

One build took 39.106 s in the compiler and 47.966 s in Wasm optimization.
Binaryen omitted its unsupported flatten pass as in the controls. Both
used the same external profile training. The candidate medians for startup,
reading and hashing, Wasm module compilation, initialization and UTF-16
input preparation were 26.388, 1.556, 7.255, 19.271 and 9.509 ms.
The final SHA-256 was
`58a07a9c9098d8037b47bca03438c0b90f1ca861d0f4541692d4d770b38af833`.

All 23 ASTs, 41,890 tokens, two API cases and seven mutation controls
matched before and after optimization. All 16 selected ES5 defineProperty
tests passed with identical source hashes and verified standalone IR execution
on both branches. Full edition coverage is pending. The broader local suite
passed 87 of 89 tests. The two counter failures in 8034 and 8044 reproduced
on the unmodified parent. The focused regression also verifies that the
live field read uses the new path after the final cleanup.
