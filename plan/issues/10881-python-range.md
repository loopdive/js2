---
id: 10881
title: "Python AOT: support range search, hashing and exact slice bounds"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10536, 10821, 10858]
---

## Problem

The staged frontend could iterate over ranges but lacked count, index, range
keys and slice.indices. The original CPython test_range also uses lazy iterator
adapters and observes the order of integer sets when generating slice bounds.

## Implementation

- Share the normalized range key between hashing and dictionary lookup.
  Use exact arithmetic for integers and preserve equality calls for other values.
- Share step-first slice conversion with range slicing and use arbitrary precision.
- Implement islice and zip_longest as lazy adapters backed by the reversible heap.
- Track the WASI set layout for constant integer, boolean and None literals and
  differences with known provenance. Keep the existing refusal for unknown orders.

## Verification

Run the unmodified CPython 3.14.6 test_range module against the WASI guest and
both direct Python backends. All 29 test IDs must match with zero skips. Exercise
wide keys, callback order, source consumption and collision order on both backends
in tests/issue-10881-python-range.test.ts.
