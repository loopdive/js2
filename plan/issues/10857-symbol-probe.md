---
id: 10857
title: Probe ordinary symbol properties by their numeric identity
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [9478, 9590]
assignee: ttraenkler/codex-astra-symbol-probe
---

## Implementation Plan

Use the canonical hash for well-known symbol method reads. Verify the own method before consulting the prototype at every table capacity.

## Finding and fix

An own iterator on a growing object can be shadowed by the inherited iterator. The fast reader started at the raw ID modulo the table capacity, while insertion and growth use a mixed ID. An empty bucket could therefore end a search at the wrong place.

The reader and insertion now share the symbol hash. Compute it once for the lookup and mask it separately for the receiver and its immediate prototype. Preserve descriptor checks, identity-only guards, tombstone handling and fallback to the full operation.

## Verification

The iterator regression failed on the parent. All three outputs selected the inherited iterator after growth. With the fix all three selected the own iterator. The regression test also checks deletion and an accessor replacement. Seven test files covering methods, symbol keys, partial objects, regular expressions and primitive receivers passed (53 tests). The full iterator file passed again after adding the pre-growth read.

In 24 alternating rounds a control with 200,000 small-table iterations took 13 ms before and after on native, 15 and 15.5 ms on linear memory and 23.5 ms in both GC runs. The separate post-growth read is outside the timing interval. The control is too short to establish a speed change.
