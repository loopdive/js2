---
id: 10467
title: Share the key list of a checked literal layout
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A for-in loop over short records rebuilds the same private key snapshot
even if only the values change. Constant key globals and their ordinary
table positions are already available to the literal table pass.

## Implementation Plan

Use literal-tables.ts to collect small non-index layouts only where
native-realm.ts supplies the for-in operation. Share placement with
known-property-table.ts. Keep recognition and guarded emission together
in literal-key-lists.ts. Reuse existing admission and prototype guards,
then check live count, positions, flags, key identity and creation order.
Return a shared internal list of names on a hit. Do not retain the
receiver or its values. Preserve the existing walk on every miss.

Bound emitted probes. Avoid additional passes over user functions, new
object fields or independent hashing. Check both targets against Node
for colliding names, indices, symbols, deletions, descriptors, mutated
prototypes, nested loops and getters. Compare native loop time with
the base and both engines, and report code size as well as misses.

## Implementation and verification

Collect bucket positions in the existing placement pass. Keep one
candidate for each size from two to four, discarding competing layouts
of the same size. Share the existing enumerable-entry check with scans.
The key vector remains internal to enumeration. Per-visit presence checks
and property reads still operate on the live receiver.

The ten focused cases agree with Node across WasmGC and Linear.
The WasmGC checks require the three-name list and exclude both the
competing two-key layouts and the four-key layout containing indices.
The first native comparison found extra work after replacing a property.
Check the creation counter before looking at buckets to reject that case.
The counter alone left a measurable penalty on repeated misses. Exclude
layouts with a name the IR sees deleted, using the existing pass over
named writes. A deletion on an unrelated object can therefore forgo a
profitable specialization. Computed deletions still exercise the live
guards. The separate replacement driver now produces the same native
text as its base.

## Merge queue correction

Equivalence shard 7 reported two traps in the self-recursive and mutually
recursive for-in cases of #7199. Compact records have no property table
until their first ordinary table read. The snapshot probe is installed
after those reads have been rewritten, so it must miss on a null table
before checking capacity. Reuse the existing walk to materialize it.
The two tests failed locally before the fix and all 45 cases passed after.
The review also identified a second lookup of the for-in intrinsic after
integration. Use the existing key list plan to mark known names.
