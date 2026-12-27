---
id: 10073
title: "Measure the two public Lodash ES exports on their own graphs"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: medium
feasibility: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [8054, 10072]
---

## Problem

The performance driver imports words and kebabCase through the entire
lodash-es barrel. An unrelated template compiler then contributes an
unsupported dynamic Function body. No result can be reported for either
mode. Loading the two published methods still requires the compiler to
resolve the imported global object behind Symbol (issue 10072).

## Implementation Plan

1. Keep the package entry check, archive, Node reference, workload,
   checksums and runtime inputs unchanged. In the performance driver only,
   import the two public default exports directly from their files.
2. Check exact identity of both functions with the barrel in the pinned
   archive and inspect the graph in each mode. Test the original operations
   on edge inputs and both generated drivers against Node.
3. With the import resolution correction present, run the real static
   and dynamic report workers without writing any aggregate artifacts.
   Verify the exact source changes used and record both measurements.

## Final verification

The driver and catalog tests passed, with exact Node function identity and both input modes. Official performance-only workers with the additional import analysis from issue 10072 on f044b0e returned measured for both optimized modules. Dynamic, checksum 54, 232507 bytes, 14.755 us Wasm vs 0.814 us Node. Static, checksum 26, 231689 bytes, 2.099 us vs 0.382 us. Nine paired rounds each gave 0.053x and 0.185x. These local runs leave the published measurements unchanged.
