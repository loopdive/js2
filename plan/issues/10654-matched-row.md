---
id: 10654
title: Access the value immediately after matching a cached row
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [9496, 9525, 10647, 10523, 10649]
---

## Decision

A cached index alone cannot establish that a receiver still has a given
property. Check the index against the current shape, compare its actual key
and immediately use the matching value on the same receiver. Emit both
reads and writes in that one helper. Keep the general slot operations
checked and remove the two helpers that exported the row operations.

## Invariant

The root shape has no array rows. Every child shape appends a key for
each additional non-fixed row. Append grows the value array before
publishing the shape. A learned fill checks capacity and installs the
array before publishing its target. Conversion to descriptors clears the
shape. No call can separate the successful key comparison and payload
access. A stale hint, shorter shape, changed key or converted receiver
takes the ordinary path.

## Validation

Compare Node with both backends across 37 fields, opposite orders,
shorter intervening records, growth, reads, writes and conversion. Check
the profiled readers still count the returned value. The original LLVM
experiment did not establish a timing gain. It recompiled one translation
unit of build 418 and cannot be used to claim end-to-end performance.

The focused wide-read, wide-write and row suites passed 25/25 before
combination. A separate review checked publication order for append,
learned fills and descriptor materialization.
