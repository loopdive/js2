---
id: 10880
title: Check for an empty table once across two masked literal probes
status: done
completed: 2027-01-01
sprint: current
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [8665, 10007, 10353, 10590]
---

## Problem

The wide literal reader masks the hash by the table length minus one,
then masks the next slot again after a collision. Linear memory compared
each slot to the length. The archived full TypeScript 5.9.3 training run
on fa140b988e28 (static field order, startup plus twelve check-and-emit
calls) reached 4,120,622 initial and 616,157 second bounds checks.
Both comparisons remained in the optimized ARM64 reader. These counts
come from LLVM branch weights on the unchanged training input.

## Implementation Plan

- Preserve the masked index fact through packed neutral code. Name the
  proof at the producer, where the mask belongs to the current table.
- In Linear, a single-element access with this proof must still trap for
  an empty sequence. Keep full range checks for wider reads. WasmGC uses
  its ordinary array instructions.
- Have the literal probes use the same collision test. A successful first
  load establishes that this table is nonempty for the next masked access.
  Leave descriptor checks and the general getter in place.

## Why this holds

For unsigned length n greater than zero, x AND (n − 1) is at most n − 1
even if n is not a power of two. At length zero the mask is all ones.
The second probe reads the same local with the same mask. No call, write
or user code intervenes. Neither a different table nor a changed index
can inherit the proof. A failed key comparison gives no property proof.

## Measurements

On the isolated original reader from the same training input, clang
22.1.8 without profile feedback emitted 316 bytes and 79 instructions.
Removing the second check gave 308 and 77. Checking length zero first
gave 304 and 76. Each variant passed 7,086 local value and miss checks
and four empty-table trap checks. No stale profile was applied to an
altered control flow.

On 563c37da6419, a separate generated program with 40,006 wide reads,
including first hits, collisions and records, gave these byte counts.

| Variant | Linear Wasm | WasmGC | Native text |
| --- | ---: | ---: | ---: |
| Base | 126612 | 92962 | 148752 |
| Only remove second comparison | 126570 | 92962 | 148736 |
| Explicit empty guard shared by both backends | 126546 | 92980 | 148728 |
| Mask proof on literal probes, empty guard in Linear | 126560 | 92962 | 148716 |

Only the last variant ships. WasmGC was byte-identical to base on that
probe. In 48 balanced groups under load, the median paired CPU time
ratio to base for the selected variant was 0.997 (bootstrap 95% interval
0.825–1.080). The second-check-only control was 1.040 (1.002–1.194).
These are short untrained native probes. No warm speedup or full
TypeScript timing is claimed.

## Verification

- `tests/issue-10880.test.ts` covers empty reads and writes, negative
  inputs, length three, and retaining the ordinary comparison.
- `tests/issue-10353-wide-prototype-reads.test.ts` compares with Node and
  counts reader invocations on both backends. Keys share the low twelve
  hash bits, reach the last slot, wrap and pass a second collision. A
  getter deletes its property. The initial fixture had zero reader calls
  and was replaced before accepting this test.
- `tests/issue-10007-packed-code.test.ts` checks the packed round trip
  and removal of the neutral fact on the way to GC opcodes.
