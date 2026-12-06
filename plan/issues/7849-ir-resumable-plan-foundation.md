---
id: 7849
title: "IR resumable-plan foundation: one suspension contract for await and yield"
status: in-progress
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

# IR resumable-plan foundation: one suspension contract for await and yield

Child A of [#7848](./7848-ir-standalone-native-generators.md). #7850 (native generator body) builds the generator
state machine on the contract this issue makes neutral. No behaviour change: async output stays byte-identical on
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

### Commit 1: mechanical rename (no other change)

| Before | After |
|---|---|
| `src/ir/core/async-plan.ts` | `src/ir/core/resumable-plan.ts` |
| `src/ir/analysis/async-plan.ts` | `src/ir/analysis/resumable-plan.ts` |
| `IrAsyncPlan`, `IrAsyncState`, `IrAsyncStateId`, `IrAsyncHandler`, `IrAsyncHandlerId`, `IrAsyncSpill`, `IrAsyncSpillStorage`, `IrAsyncSpillUpdate`, `IrAsyncPlanValue`, `IrAsyncResumeValue`, `IrAsync*Terminator`, `IrAsyncPlanInvariantCode`, `IrAsyncPlanVerifyError`, `IrAsyncPlanInvariantError` | the same names with `IrResumable` |
| `asAsyncStateId`, `asAsyncHandlerId`, `verifyIrAsyncPlan`, `assertIrAsyncPlan`, `createIrAsyncPlan`, `serializeIrAsyncPlan`, `hashIrAsyncPlan` | `asResumableStateId`, …, `hashIrResumablePlan` |
| terminator kinds `resolve` / `reject`, `rejected: { kind: "reject" }` | `return` / `throw`, `rejected: { kind: "throw" }` |

Unchanged on purpose:
- The Promise-only names stay async: `IrCanonicalPromiseAbi`, `canonicalPromiseAbi`, `IrAsyncRuntimeIntent`,
  `irAsyncPlanNeedsNumberBridge`. The runtime frame operation `resolve` (`runtime/wasmgc/async/…`) is a Promise
  settlement, not a plan terminator, and is also unchanged.
- **The `IrFunction.asyncPlan` field is not renamed.** It has 451 uses in 119 files, and 15 open PRs touch those
  files (mostly `src/ir/program/validation.ts`, the eval/Script lanes). The type-and-module rename touches 22 files,
  and only #7836 overlaps (`core/nodes.ts` re-exports). Agreed order: [#7526 comment](https://github.com/loopdive/js2/pull/7526#issuecomment-7454666898).
  The field rename is a later follow-up, once those PRs land.
- `scripts/compiler-boundaries.json` follows the module move.

### Commit 2: split the verifier by concern, one liveness

- `analysis/resumable-plan.ts` keeps the generic graph verifier and exports one liveness:
  `resumablePlanLiveIn({ entry, params, states, handlers })`. It returns each state's live-in set, from the existing
  `stateLiveness` and `stateEdges` and the fixpoint now inlined in `verifyIrResumablePlan`
  (`analysis/async-plan.ts:677-702`). The verifier calls it.
- New `analysis/promise-plan-abi.ts` holds the Promise-only checks moved verbatim: `verifyCanonicalPromiseAbi`,
  `requiredRuntimeIntents`, `irAsyncPlanNeedsNumberBridge`. `verifyIrResumablePlan` calls them for
  `kind: "async-function"`, the only kind today.
- `async-linear-prepare.ts` deletes `stateLiveness`, `sameValueSet` and `computeLiveSets` (L339-395). It builds its
  plan states with an empty `live` list, asks `resumablePlanLiveIn`, then fills `live` from the target state's
  live-in minus the resume value, as it does today.

  Equivalence argument: the producer's state bodies are flat (`const` plus helper `call`, no nested result-defining
  instructions), so deep and shallow definitions agree. It has no handlers and no updates. Its terminal value is the
  `return` terminator's operand, which `terminatorUses` already counts. `check:prepared-bytes` confirms it.

### Not in this issue (moved to #7850, where their first user lands)

The approved #7848 plan put two more things in A. Both would have no production user in A, and async must stay
byte-identical, so neither lands here:
- the generator kind, its ABI, the `cause: "await" | "yield"` suspend field and the `finally` handler kind;
- the structured-control splitter (`passes/resumable-split.ts`). Adopting it for async functions would change their
  output, so that is a separate async follow-up.

### Acceptance criteria

Correctness:
- `check:prepared-bytes` identical to main.
- gc `byte-diff-corpus --corpus sample` IDENTICAL.
- Async plan tests pass unchanged apart from names: `tests/ir/issue-1373b-async-plan.test.ts`,
  `tests/issue-4104-ir-async-plan-runtime-consumer.test.ts`, `tests/issue-3518-prepared-async-frame-plan.test.ts`
  and the other 19 files that import the renamed names.
- Node 25, and acorn M1 and M2 unchanged.

Code quality:
- One liveness implementation in `src/ir/` (grep for `stateLiveness` finds only `analysis/resumable-plan.ts`).
- The generic verifier has no Promise vocabulary. Every `promise.*` intent and the canonical Promise ABI live in
  `promise-plan-abi.ts`.
- Commit 1 is reviewable as a pure rename (`git diff -M` shows renames plus identifier substitutions only).
- No loc or func budget grant: `analysis/resumable-plan.ts` shrinks, and `async-linear-prepare.ts` shrinks.

## Overlap

| Issue or PR | Boundary |
|---|---|
| #1373b, #3527 | Own the async producers. Neither has a live claim. The order is posted on #7526. |
| PR #7836 | Edits `core/nodes.ts`. #7849 changes only its async-plan re-export lines. |
| #7850 | Consumes the neutral contract. Depends on this issue. |
