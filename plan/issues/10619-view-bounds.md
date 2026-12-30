---
id: 10619
title: Use the selected element width for bounds checks on numeric reads
status: done
completed: 2026-12-30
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

A dynamic numeric reader computes the size of the element from a packed table
before selecting a decoder that already knows that size. The native Uint8Array
loop still pays for that calculation even after inlining the reader.

- In src/runtime/wasmgc/values/realm-typed-array-bodies.ts use the existing
  layout dispatch for the bounds check and the byte position. Share the
  index and carrier checks with writes. Keep the general reader for other
  element types and the normal Get on a miss.
- Reuse the view and element length operations in
  src/runtime/wasmgc/values/realm-buffer-bodies.ts. Avoid a second selector
  or a second layout table. Keep the common helper small enough for inlining.
- Exercise all direct widths, offsets, non-integer keys, invalid views, and
  other numeric and BigInt views. Check checksums and paired native timings
  on fixed and mixed inputs against main, Node and Bun.

## Result

The read snapshots the byte length once. It rules out invalid views and
indices beyond the byte window before dispatch. The Uint8 decoder needs no
further check. Wider arms use their constant shifts. Only the fallback
consults the packed width table. Writes keep their original element check.

On macOS arm64 with ec2908891b plus the changes in PRs 10331 and 10341,
the median paired time for two million reads fell by 7.3% on Uint8Array
and 7.8% alternating between Array and Uint8Array. With Float64 second,
the mixed Float64 case was flat and Uint32 cost 1.3% more. These are
96 fresh process pairs per case across three comparisons. The standalone
change had little effect on Uint8Array without loop inlining.

The offset-view regression covers all direct widths on both backends.
The shared read test now counts Float16's two uses of its two input bytes
and verifies that the Uint8 load precedes the first size shift.
