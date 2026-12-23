---
id: 8186
title: "Break recursive array conversion lowering in declaration-only entries"
status: done
created: 2026-12-20
updated: 2026-12-20
completed: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [7777, 8060, 7983]
assignee: "ttraenkler/codex"
---

# Break recursive array conversion lowering in declaration-only entries

On 25e530fc the indexed record controls and the array tail control overflow
the compiler stack before emission. An entry containing only functions has
no initializer to own conversion helpers. Expanding OrdinaryToPrimitive
inline emits Array.prototype.toString, join, length conversion and another
OrdinaryToPrimitive. Even an unexecuted arm recursively builds the next one.

## Implementation Plan

- Choose a terminal owner when the entry has no initializer and the realm
  includes arrays. Prefer the entry terminal and fall back to the first
  source terminal for a re-exporting entry.
- Let the same dynamic contract select sharing and own lifting. Reuse
  the existing derived-unit ordinals, helper memoization and provenance.
  Keep non-array initializer-free programs inline.
- Check nested conversion and a replaced join on a single receiver. Require
  one shared array helper, no abort bodies, no imports and no synthetic
  initializer. Preserve the existing mutation and profiling tests.

## Validation

The new regression overflows on 25e530fc. The repaired program returns
4272, including exactly two observable calls. The standalone tests for
indexed records, array tails, compact records and conversion sharing cover
the original failures and the non-array control. This corrects compilation.
Runtime tail-call exhaustion in ES2015 is a separate issue.
