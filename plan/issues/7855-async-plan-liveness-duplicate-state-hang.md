---
id: 7855
title: "verifyIrAsyncPlan hangs on duplicate state ids with different edges"
status: done
completed: 2026-12-06
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
assignee: "ttraenkler/T-main-red2"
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

## Measurements (main `7dcd55d8`, 2026-12-06)

- The repro above (`.tmp/repro-7855.mts`: states `0: goto 1`, `1: goto 2`, `1: complete`, `2: reject p0`) still hangs:
  `timeout 20` exits 124 and prints nothing.
- `asyncPlanLiveIn` (`src/ir/analysis/async-plan-graph.ts`) has two callers:
  - `verifyIrAsyncPlan` (`src/ir/analysis/async-plan.ts`), which can see unverified input. It is reached from
    `src/ir/runtime/verify.ts`, `src/ir/program/population.ts` and `src/ir/runtime-program-producers.ts`.
  - The linear producer (`src/ir/async-linear-prepare.ts`), which builds its own graph with unique ids.
  So only the verifier can pass duplicate ids.
- Tests that assert `duplicate-state`: `tests/issue-7849-async-plan-liveness.test.ts` (expects exactly
  `["duplicate-state"]` for duplicates with the same successor edges) and
  `tests/issue-3527-linear-suspension-preparation.test.ts` (expects `duplicate-state` among the errors). Both stay
  compatible with the fix below.

## Implementation Plan

- **Choice: skip liveness when the state table is ill-formed** (the first option above). The `asyncPlanLiveIn` call
  and the suspend-live and spill checks that read its result move unchanged into a sibling of `verifySpillUpdates`,
  `verifyLiveSpills`, which `verifyIrAsyncPlan` calls only when no `duplicate-state` was reported.
- **Why not first-wins:** running the fixpoint over the verifier's first-wins map would keep reporting liveness
  errors for a graph whose real edges are ambiguous. Liveness over an ill-formed state table has no meaning.
  `asyncPlanLiveIn` keeps one precondition, unique state ids, which its only other caller (the linear producer)
  already meets. The precondition goes into its doc comment; no defensive dedupe is added to the shared helper.
- **Module:** `src/ir/analysis/async-plan.ts` (the guard) and `src/ir/analysis/async-plan-graph.ts` (the doc comment
  only). The moved checks form one sibling helper; there is no second duplicate check, because the verifier already
  records `duplicate-state` while it builds `states`.
- **Effect:** only plans with duplicate state ids change: they no longer get the liveness and spill errors after
  `duplicate-state`, and they no longer hang. Valid plans are unchanged, so emitted bytes cannot change. Check with
  `check:prepared-bytes` and the gc sample byte A/B.
- **Test:** a new `tests/issue-7855-async-plan-duplicate-state-liveness.test.ts`:
  - the repro returns `["duplicate-state"]` within the test timeout;
  - a contrast plan, the same graph without the duplicate, still reports its liveness errors, so the skip is tied
    to the duplicate.
- **Code-quality criterion:** one guard where the sibling helper is called, the shared graph helper unchanged except
  for its stated precondition, and that precondition stated once, in its doc comment.

## Result

- `verifyIrAsyncPlan` gates the new sibling `verifyLiveSpills` (the liveness, suspend-live and spill checks moved out
  of it unchanged) on `duplicateStates`, which is set where `duplicate-state` is reported. `asyncPlanLiveIn` states its
  unique-id precondition.
- `tests/issue-7855-async-plan-duplicate-state-liveness.test.ts`: 4/4.
  - The repro returns `["duplicate-state"]`. On base `src` this file hangs and the outer timeout kills it.
  - With unique ids, a wrong live set is still reported (`liveness-mismatch`).
  - With a duplicated id only the liveness checks are skipped: `unreachable-state`, which runs after them, is still
    reported (the lead's extra row).
- `tests/issue-7849-async-plan-liveness.test.ts` 1/1, `tests/issue-3527-linear-suspension-preparation.test.ts` 4/4.
