---
id: 7849
title: "IR async-plan foundation: one liveness, verifier split by concern"
status: done
completed: 2026-12-06
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [1373b, 3527, 7850]
---

# IR async-plan foundation: one liveness, verifier split by concern

Child A of [#7848](./7848-ir-standalone-native-generators.md). #7850 (native generator body) builds its state
machine on this plan graph and liveness. No behaviour change: async output stays byte-identical on
gc and on the Prepared path.

## Problem

The IR's suspension contract is named and shaped as async-only, although only its ABI is Promise-specific:

- `src/ir/core/async-plan.ts` (158 lines): states, spills, handlers and terminators are generic, but every type is
  `IrAsync*` and two terminators are named after Promise settlement (`resolve`, `reject`).
- `src/ir/analysis/async-plan.ts` (855 lines) mixes two concerns. The graph checks (values, spills, edges,
  liveness, handlers, purity, canonical hash) are generic. The canonical Promise ABI check, the runtime-intent
  derivation and the number-bridge query are Promise-only.
- Liveness exists twice. `stateLiveness` and `sameValueSet` are in `analysis/async-plan.ts:142-230` and again in
  `async-linear-prepare.ts:339-395`, which adds its own fixpoint `computeLiveSets`. The verifier then recomputes the
  producer's `live` sets and requires equality, so the two copies must agree forever.

## Implementation Plan

### No type rename (lead decision, 2026-12-06)

The approved plan renamed `IrAsync*` to `IrResumable*`. It was measured and dropped:
- Types only, it touches 21 src and 29 test files. Six of those test files already fail on main:
  - `issue-3518-native-clock-projection` (12 tests);
  - `issue-3527-prepared-async-any-carrier` (8);
  - `issue-4110-ir-fetch-all-parallel` (7);
  - `issue-3518-provider-verification-ownership` (1);
  - `issue-4104-ir-async-plan-runtime-consumer` (1);
  - `tests/ir/issue-1373b-async-plan` (1).
- The pre-push hook runs each changed root test file alone, so the rename cannot land before those are fixed. The
  main-red tests go to another lane.
- Module paths would also move layer entries of `scripts/compiler-boundaries.json`, which
  `check-compiler-boundaries --mode inventory` reports as `activation-demoted`.

Generator code uses the `IrAsync*` names. If it reads badly, the rename is proposed again once those tests are green.

### Split the verifier by concern, one liveness

- New `analysis/async-plan-graph.ts` holds the plan's control and data flow, moved verbatim from the verifier:
  `stateEdges`, `terminatorUses`, `stateUpdates`, `updateMap`, `stateLiveness` and `sameValueSet`. It also adds one
  export, `asyncPlanLiveIn({ entry, params, states }, handlers)`: the fixpoint that was inlined in
  `verifyIrAsyncPlan` (`analysis/async-plan.ts:677-702`), which the verifier now calls. A second new export,
  `suspendLiveValues`, holds the live-across-suspend set; before, the verifier's `expected` and the producer's `live`
  each derived it.

  A separate module keeps the export list of `analysis/async-plan.ts` unchanged.
  `issue-3518-semantic-verification-ownership` pins that list.
- New `analysis/promise-plan-abi.ts` holds the Promise-only checks moved verbatim:
  - `canonicalPromiseAbi`, `verifyCanonicalPromiseAbi` and `irAsyncPlanNeedsNumberBridge`;
  - `verifyPromiseSettlement`: the `resolve`-terminator fulfillment check, from the verifier's state loop;
  - `verifyPromiseRuntimeIntents` (with `requiredRuntimeIntents`) and `sortPromiseRuntimeIntents`.

  The verifier calls each at its old position, so the error order is unchanged. `analysis/async-plan.ts`
  re-exports `canonicalPromiseAbi` and `irAsyncPlanNeedsNumberBridge`, so no importer changes.
- `async-linear-prepare.ts` deletes `stateLiveness`, `sameValueSet` and `computeLiveSets` (L339-395) and the
  `terminalValue` field. It builds its plan states with an empty `live` list, asks `asyncPlanLiveIn`, then fills
  `live` from `suspendLiveValues`, the target state's live-in minus the resume value, as it does today.

  Equivalence argument: the producer's state bodies are flat (`const` plus helper `call`, no nested result-defining
  instructions), so deep and shallow definitions agree. It has no handlers and no updates. Its terminal value is the
  `resolve` terminator's operand, which `terminatorUses` already counts. `check:prepared-bytes` confirms it.

### Not in this issue (moved to #7850, where their first user lands)

Two more items from the approved #7848 plan move to #7850, where their first user lands:
- the generator kind, its ABI, the `cause: "await" | "yield"` suspend field and the `finally` handler kind;
- the structured-control splitter.

In #7849 neither would have a production user, and async output must stay byte-identical. Adopting the splitter
for async functions would change their output, so that is a separate async follow-up.

### Acceptance criteria

Correctness:
- `check:prepared-bytes` identical to main.
- gc `byte-diff-corpus --corpus sample` IDENTICAL.
- The async plan tests keep the results they have on main. A new test, `tests/issue-7849-async-plan-liveness.test.ts`,
  pins that local liveness is keyed by state id. A first draft keyed it by array index and never settled on two
  states that share an id, have no successors, and differ in their uses; review round 1 found it.
- Known and unchanged: on main, too, the fixpoint never settles when duplicate state ids differ in their edges
  (round 2 repro: states `0: goto 1`, `1: goto 2`, `1: complete`, `2: reject p0`). Fixing it changes the verdict for
  duplicate ids, so it is a follow-up,
  [#7855](./7855-async-plan-liveness-duplicate-state-hang.md), not part of this zero-behaviour-change refactor.
- Node 25, and acorn M1 and M2 unchanged.

Code quality:
- One liveness implementation in `src/ir/`: grep for `stateLiveness` finds only `analysis/async-plan-graph.ts`.
- The generic verifier has no Promise vocabulary. Every `promise.*` intent the verifier checks, and the canonical
  Promise ABI, live in `promise-plan-abi.ts`. Producers still write the intents they need.
- `IrAsyncPlanInvariantCode` moves to `core/async-plan.ts`, so the Promise module and the verifier share it without a
  type-only import cycle. `analysis/async-plan.ts` re-exports it.
- Moved code is verbatim. `asyncPlanLiveIn` is the verifier's fixpoint, still keyed by state id, and it takes the
  verifier's handler table instead of rebuilding it. The "live across a suspend" set is one helper,
  `suspendLiveValues`, used by the verifier and the producer.
- No loc or func budget grant: `analysis/async-plan.ts` goes from 855 to 592 lines and `async-linear-prepare.ts` from 610 to 535.

## Overlap

| Issue or PR | Boundary |
|---|---|
| #1373b, #3527 | Own the async producers. Neither has a live claim. The order is posted on #7526. |
| #7850 | Consumes the neutral contract. Depends on this issue. |
