---
id: 10644
title: Probe live collection methods at wide literal reads
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [9496, 9683, 10353, 10590]
assignee: ttraenkler/codex-astra-collection-reads
---

## Implementation Plan

A missed own entry at a literal read normally goes to the full record and
property lookup. For arrays with only a length entry and for maps and sets
with no own properties, a data field on the current prototype can answer.

Use the method names from the realm catalog and the keyed collection
contract to decide where to try. Keep the own probe first. In
`wide-record-tables.ts`, check the exact receiver brand and property count,
then inspect the current parent and its current table. Reuse the live data
probe including the key and descriptor checks. Keep the original receiver
and general read for every failure. An identity miss alone cannot prove
absence. A computed key, index or length keeps its current path.

In `wide-record-places.ts`, choose the reader when placing the literal.
Emit a reader only when its runtime family and a matching site are present.
Include it in fixed field selection. Keep the existing layouts intact.

## Acceptance

- Exercise current prototypes, replacement, accessor reentry, own shadowing,
  proxies, null links and separate array elements and length on both targets.
- Corrupt a hint in a separate instrumented module and verify that the
  original reader receives the misses with the same program result.
- Check all three outputs together for unused names and compare live method
  reads, own fields and misses on the same inputs.

## Verification

A single-slot check left a colliding entry to the general reader. Sharing
the ordinary table search handles collisions with the same descriptor
checks. A separate control verifies that a program using an ordinary
field with a collection method name can omit the extra reader.

All 76 tests across ten files and 68 isolated language conformance cases
passed. Two parser programs and five access controls produced identical
binaries to the base on all three targets. A compiler workload improved
its median warm time on all three targets over 16 paired runs.
