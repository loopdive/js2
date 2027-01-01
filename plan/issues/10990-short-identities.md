---
id: 10990
title: Store private object identity hashes in one word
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
related: [8381, 8482]
---

## Implementation Plan

A closed program can encode null and every boxed small integer in one unsigned word.
The optional identity field stores just these values. Fewer bytes per object may
avoid an entire heap expansion on programs that allocate many ordinary objects.

- Use the existing declaration in object-layouts.ts and the js-object role to
  identify the mutable identity slot. Keep one layout per canonical type in
  declared-types.ts and pass the layout down the hierarchy in record-layout.ts.
  Preserve the public encoding and all other reference fields.
- Check stores from object-lowering.ts and static-image.ts. Keep the written bits
  intact across startup and reuse. Read back the unsigned word in held-references.ts
  and keep it out of the collector's object edges.
- Share the descriptions of scalar load and store widths in record-layout.ts.
  Keep the output layer within its existing size budget.
- Test identity, null, adjacent fields, canonical aliases, subtypes and the public
  representation. Check collection lookups and compact records. Build all three
  outputs from the same IR and compare rotating paired runs against the parent.
  Require matching results, unchanged GC modules and a repeatable reduction in
  peak memory on two allocation-heavy workloads.

## Review plan

Keep the meaning of each field with its record role. The private backend
should store any agreed nullable i31 slot in a word. Compute the intersection
across canonical declarations, including declarations with no such field.
Check both alias orders and an ambiguous field name. The layout and the
collector must continue to agree, including for fields copied before analysis.

## Result

Record roles now declare which fields can only contain null or a boxed
small integer. The private layout uses a four-byte slot for each such
field that all canonical aliases agree on. The identity hash is the first
field with that contract. A shared table defines each
storage width and the corresponding load and store. Canonical types that
disagree on the field keep wide slots. Initial values and later stores must
be null or boxed small integers. The collector skips the integer, while a
write to a null receiver still traps.

In 16 paired runs per workload against 9bd2938aa5, median peak resident
memory for the two native programs fell from 59.3 to 45.1 MiB and from
74.5 to 47.2 MiB. Median repeat times fell from 480 to 468.5 ms and
309 to 298 ms. The linear modules ran faster in 16 and 15 pairs,
respectively. All five programs produced the expected results on both
calls. Their WasmGC binaries were unchanged.
