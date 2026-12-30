---
id: 10573
title: Answer own-field predicates from scalar records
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

Generalize the existing truthy-field count annotation to describe the two
queries scalar records can answer. In direct-method-calls.ts reuse the
intact call-chain proof and require an entire two-parameter body that only
forwards its arguments. In scalar-records.ts use the same local escape
and data descriptor checks as ordinary reads. Reuse its def-use index
for immutable fixed vectors. Compute a membership word only for known
string elements, keeping the original bounds check and the result for
an absent index. Reject mutable or escaped tables and other conversions.

## Verification

Compare with Node on both backends including side effects, out-of-bounds
indices, unknown keys, and replacement methods. Inspect emitted calls and
compare native execution against the parent build, Node, and Bun.

106 tests passed in five files with allocation checks, including the
regression for a discarded view. The arm64 native comparison used
32 fresh processes per engine per workload, 1,000 warm-up calls and
four million measured queries with inputs from process.argv. Alternating
"id" and "missing" changed from 14.105 ms on 029c1c0520 to 0.157 ms,
versus 18.088 ms on Node 24.24 and 5.738 ms on Bun 1.5.0 build --compile.
The optimized loop no longer calls the predicate or the table probe.
Eight names with an LCG-selected index improved from 80.701 to 51.885 ms,
behind Node (38.836) and Bun (46.983). Array and fast-deep-equal controls
kept identical machine instructions. See the PR for the complete table.
