---
id: 10081
title: "Run the npm API probes with the declared standalone clock and verify every clsx operation"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [3748, 3749, 3996, 9195]
---

## Problem

The Redux API workload imports the embedding clock. The generic project
probe reads importObject without a provider and never calls the compiled
workload. Independently, the clsx API regression test requires a specific
operation to throw even when all 18 operations return the correct strings.
The report generator also lists that stale failure.

## Implementation Plan

- Bind the clock through the normal compiled import adapter. Only bind
  capabilities declared by the compiled program. Exercise a real clock
  read and verify that the same module rejects an absent provider.
- Compare every compiled clsx result with its native string, including the
  operation name and status. Retire the obsolete failure from generated
  reports without rewriting published data.
- Run the pinned Redux workload and the clsx operation suite unchanged.
  Keep these separate from the upstream package test selections.

## Verification

On the IR-only parent 727a40824222 the two Vitest files passed all four
tests with DOGFOOD_CLSX=1. The 18/18 strings include the truthy number and
array of objects. Without the adapter the same Redux graph rejects the
missing deps.dateNow before instantiation. The unmodified Redux 5.0.1
harness now returns the expected 781 from the 852,254-byte module. A
separate test calls Date.now inside the module and checks it against the
two host timestamps bracketing the probe. Hono also passed its original
workload. Typecheck passed. No benchmark or generated data was edited.

The permanent checks are tests/dogfood/npm-workload-clock.test.ts and
tests/dogfood/clsx.test.ts. After integration with main at b16cd780ac38,
both files passed all four checks again. The same Redux workload matched
781 and TypeScript 7 reported no errors.
