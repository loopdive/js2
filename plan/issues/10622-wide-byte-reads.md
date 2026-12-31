---
id: 10622
title: Read consecutive little-endian bytes as one checked word in Linear
status: in-progress
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A dynamic numeric getter on Int32Array currently emits four individual
byte loads and bounds checks on ARM64. The loads all refer to the same
sequence and consecutive places in it.

- In src/backend/linear/function-lowering.ts identify complete little-endian
  byte reads. Reuse element access in object-lowering.ts and check the whole
  range before one unaligned load. Do not combine calls, shared-memory
  operations, different bases, unknown shifts or potentially observable steps.
- Check zero, unaligned, last valid, invalid and wrapping positions. Compare
  16, 32 and 64-bit results against Node and run existing view tests.
- Measure emitted loads and paired native loop times on the same inputs
  against main, Node and compiled Bun. Check byte and mixed receivers too.

Keep the recognition in byte-reads.ts. Share the existing address and
bounds logic for single and multiple bytes and keep all write paths unchanged.
A non-match must continue through the existing reader without changing its code.
The other little-endian uses in BigInt limbs and source-map string storage do
not access this sequence of bytes. The old-objects draft changes region cleanup
and write barriers, which are outside the read path.

## Result

The matcher recognizes complete little-endian reads of two, four and
eight bytes. It retains the original assignment of the sequence and the
last OR. It ignores ranges with intervening source markers. Address
generation is shared with scalar reads. checkRange in record-layout.ts
also accepts a constant length, widening before addition. Dynamic byte
order, calls, wider sequence elements and stores keep the existing code.

Against fca749aad9 on ARM64, 40 paired native runs of two million reads
each saved 10.0% on Uint16Array, 26.4% on Uint32Array, 26.2% on Int32Array,
38.3% on Float64Array and 19.9% on mixed Float64Array and Array. The
Uint8Array control cost 3.5% more. On the queued view-bounds change the
byte controls moved by at most 0.2% in 36 pairs and the mixed Float64Array
and Uint32Array cases saved 20.3% and 22.8%. Keep the view-bounds
change ahead of this one.

Tests cover exact values and traps on both backends, changes of base,
index and order, the load widths, and a compiled numeric getter.
