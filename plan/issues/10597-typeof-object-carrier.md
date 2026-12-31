---
id: 10597
title: Test the object tag of a dynamic value without repeating primitive checks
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

A dynamic comparison against the object tag can test null and the
complement of every other admitted kind. Compare the cost of testing
the excluded kinds with a positive test of the object representations
in this program. Check the original operand for undefined emulation
and keep proxy peeling ahead of the general answer.

## Implementation

- Collect the fixed element kinds after the array analysis converges.
  A sealed instance, growing array or sealed typed array inherits the
  shared header. A fixed array has a separate type for each element
  representation. Resolve these shapes once, on demand.
- In the standalone lane, combine the realm object test, the known
  shapes and null if applicable. Limit that set to fewer tests than
  the number of possible input kinds. The existing disjunction and
  comparison sense handle both equality and inequality.
- Use the existing general answer for possible proxies, forced misses,
  unproven representations and standalone typed table storage. The
  latter can exist even when sealed constructor analysis is absent.
- Check the generated IR and the answers against Node on both targets.
  Preserve the caller's evaluation order. Compare equivalent warm
  native loops with different input mixes and fast-deep-equal 3.1.3.

## Verification

95 tests in seven files passed. The IR check verifies all three fixed
array types, the shared header and the absence of the direct realm
test on forced misses. The JavaScript warning expectation also failed
on 3700aada43 and now uses the same Node comparison as its siblings.

Across 80 rotating native process groups per workload on Apple Silicon,
the median paired time fell 4.5% for mixed tags, 2.4% for object inputs,
2.2% for primitives with a function and 1.9% for fast-deep-equal on
arrays. Object pairs showed no stable gain. Startup is excluded.
