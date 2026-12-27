---
id: 10119
title: "Read lint on the Stylelint default export in both npm performance drivers"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
feasibility: easy
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [8054, 8093, 10107]
---

# Read lint on the Stylelint default export

Stylelint 17.14.1 publishes `default` and `module.exports` from
`package/lib/index.mjs`. Its default export has a `lint` method.
Reading `lint` on the module namespace misses that method. On Node
25.9.0 the existing driver returns 17 for one static input and 46
for one dynamic input with seed 4381. The native oracle returns
18 and 47. The difference accumulates once per iteration.

## Implementation Plan

- In the Stylelint spec in `tests/dogfood/npm-compat-perf-specs.mjs`,
  use the existing default import convention after checking that the
  Prepared path preserves the binding in the benchmark function.
  Remove the unnecessary namespace lookup. Preserve the package entry,
  inputs, length calculation, callable check and native oracle.
- In `tests/issue-10119-stylelint-default-export.test.ts`, reuse the
  pinned package setup and the production driver generator. Check the
  actual entry and both generated modules on Node against the native
  operation, including the two-digit index in the dynamic source.
  Verify the one-iteration checksums independently.
- Keep the package source and other workloads unchanged. These tests
  establish driver agreement without requiring a full Stylelint build.

## Results

The new tests reproduced both mismatches before the change. With the
direct default import, the two regression tests and all 18 existing
Prepared import-binding tests pass. A separate Node 25.9.0 run with the
original relative package specifier and seed 4381 agreed at 1, 11 and
1,000 iterations. Static totals were 18, 198 and 18,000. Dynamic totals
were 47, 518 and 47,090.

An isolated WasmGC check of the generated drivers with a callable
default export carrying a method also returned those totals. This
checks the import binding only. The full Stylelint graph has separate
compiler blockers. No package timing is claimed.
