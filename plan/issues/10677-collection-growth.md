---
id: 10677
title: Reuse part of the space recovered by a copying collection
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: backend
goal: performance
related: [9466, 10157, 10191, 10598]
assignee: ttraenkler/codex-astra-collection-growth
---

## Implementation Plan

A repeated large task can free almost everything in its outer loop.
The reduced heap then triggers collections in the inner loops and
at function boundaries while most allocations are still in use.

Measure the space recovered after copying in src/backend/linear/collector.ts.
Use half of it as a bounded growth allowance before the next loop or
nonrecursive function collection. Share the existing loop threshold.
Preserve the checks for address space, recursive functions and host
boundaries. Keep the in-place collector and object layout unchanged.

## Acceptance

- Exercise repeated phases, a large phase followed by smaller ones,
  references from older objects and collections near the address limit.
- Compare complete npm runs including warm calls, process startup and memory.
  Build all three outputs together and check both answers in every process.
- Avoid an extra check on each backward branch. Maintain the existing
  minimum loop growth and limit the feedback to half of the copying budget.

## Verification

Only a copying collection in a loop can raise the allowance. Reset it
when a function, host or in-place collection intervenes. An earlier
version also reused space recovered by a function. After one large
task and twelve smaller ones that raised linear memory from 378 to
848 MiB. The corrected version uses 378 MiB again.

All 111 checks in twelve files passed, including large addresses,
recursion and in-place compaction. Six programs were built for all
three targets together, then checked twice per process. The linter
used 11 instead of 19 collections across two calls. Its warm native
time fell by about 7 percent while peak resident memory grew by about
2 percent. The parser and utility workloads used less memory. The
other three workloads showed small changes in both directions.
