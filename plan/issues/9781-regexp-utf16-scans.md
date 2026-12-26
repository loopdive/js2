---
id: 9781
title: "Use sequence scans for regular expression start positions and delimiters"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
---

# Use sequence scans for regular expression start positions and delimiters

## Implementation Plan

Use the existing find operation in the Prepared matcher when a non-sticky
search has one possible first unit and for runs ending at one delimiter
with no possible earlier exit. Preserve the subject slice, backtracking
and work accounting. Generalize src/backend/linear/sequence-scans.ts to
UTF-16 with eight lanes per vector. Compare short and long inputs with
Node and both standalone backends. Check sticky, nonzero offsets and
end boundaries. Measure separate independent instances in workers.

## Result

The direct matcher shares the existing sequence find operation. Linear
searches eight UTF-16 units at once with a scalar tail for short spans.
WasmGC uses the same plan with scalar reads. Only retry after a failed
first comparison, respecting sticky mode and the existing search window.
A negated singleton run followed by that delimiter can skip exactly to
its only possible exit. Charge each skipped unit to the work budget.

Regression coverage in `tests/issue-9781-regexp-utf16-scans.test.ts`
checks slices, boundaries, captures, lastIndex, sticky mode, single
surrogates and the generated SIMD operations.

Run `node --import tsx benchmarks/npm-worker-batches.mjs marked linear`
or choose `standalone` for WasmGC. The host benchmark reuses independent
instances on one, two or four workers. It validates each job's checksum
against Node and reports batch throughput including message delivery.
An individual synchronous match stays on its calling thread.
