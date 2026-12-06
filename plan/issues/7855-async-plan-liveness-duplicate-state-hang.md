---
id: 7855
title: "verifyIrAsyncPlan hangs on duplicate state ids with different edges"
status: backlog
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
related: [7849]
---

# verifyIrAsyncPlan hangs on duplicate state ids with different edges

## Problem

`verifyIrAsyncPlan` runs the liveness fixpoint (`asyncPlanLiveIn`, `src/ir/analysis/async-plan-graph.ts`, moved
there by #7849 without change) even after it has reported `duplicate-state`. Local liveness is keyed by state id,
so the last duplicate wins. Each duplicate's edges still write the same `liveIn` entry, though, so when two
duplicates have different successors the entry flips on every pass and the loop never ends.

Repro, found in #7849's review round 2: states `0: goto 1`, `1: goto 2`, `1: complete`, `2: reject p0` (p0 a
parameter). It hangs on main (986a03e8a5) and on #7849's head. Exit 124 under `timeout 20`.

The verifier is reached from unverified input (`src/ir/runtime/verify.ts`, `src/ir/program/population.ts`). A
malformed plan should give an error list, not hang the compiler.

## Implementation Plan

- In `verifyIrAsyncPlan`, check liveness only when the state table is well formed: no `duplicate-state` was
  reported. Liveness over an ill-formed graph has no meaning. Alternatively, run the fixpoint over the verifier's
  first-wins state map. Pick one and state why.
- This changes the verdict for malformed plans only: those with duplicate state ids lose the liveness and spill
  errors that follow `duplicate-state`. Valid plans are unaffected. `check:prepared-bytes` and the gc sample must
  stay identical.
- Test: the repro above returns `["duplicate-state", …]` within the test timeout, in
  `tests/issue-7849-async-plan-liveness.test.ts` or a new `tests/issue-7855-*.test.ts`.
