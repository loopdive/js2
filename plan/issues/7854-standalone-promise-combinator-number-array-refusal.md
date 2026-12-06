---
id: 7854
title: "Promise combinators over number[] fall through to the retired env.Promise_* host import; refuse by name (and the pending 4110 retarget)"
status: in-progress
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: codegen, tests
goal: ir-full-coverage
sprint: current
related: [2867, 2961, 4110, 5197, 6979, 7853]
# 2026-12-06 (#7854): the refusal is a 4-line guard at the point where compileNamespaceStaticCall picks the host
# fall-through; the alternatives (a helper in the also-capped promise-combinators.ts, +17, or a one-function module
# in src/codegen/) grow more. The adjacent R3-2 comment is rewrapped to keep the net growth at +4.
loc-budget-allow:
  - src/codegen/expressions/call-namespace-static.ts
func-budget-allow:
  - src/codegen/expressions/call-namespace-static.ts::compileNamespaceStaticCall
---

# #7854 — Promise combinators over `number[]` reach a retired host import

## Measurements (main `3751db78`, 2026-12-06)

- **Program:** `export async function f(values: number[]): Promise<number> { await Promise.all(values); return 1; }`.
  It fails on every target already, with no binary. Only the diagnostic differs:
  - `gc`: the late #6979 refusal: "The host-semantic implementation was removed (#6979); this module would need
    retired host imports: env::Promise_all (env builtin 'Promise_all' is not an adapter, capability, lifecycle hook or
    accelerator). The construct has no native lowering yet — a native regime gap belongs to #5385."
  - `standalone`: the #2961 "Host import leak (warning)" for `env.Promise_all`, then the same #6979 error.
  - `wasi`: an allowlist warning for `env.Promise_all`, then unrelated follow-on errors (`__get_builtin`).
- `Promise.race`, `allSettled` and `any` behave the same. A `Promise<number>[]` argument and an array literal compile
  on all three targets.
- **test262:** the standalone baseline (`test262-standalone-current.jsonl`, run 2026-12-06 03:25) has 0 rows with a
  host import leak. Its 25 `Promise_all*` rows are `allSettled` refusals from #6979 on another path. So no test262 row
  changes.
- **Where the path is chosen:** `src/codegen/expressions/call-namespace-static.ts`, in the Promise aggregator branch.
  The argument is probed with its natural type:
  - `resolveExternrefVecArg` admits `Promise[]`-shaped vectors;
  - `resolveF64VecArg` admits a `number[]` only for R3-2's observable combinator;
  - `isDynamicCombinatorArgEligible` excludes `__vec_` structs.
  So a `number[]` fell through to `ensureLateImport("Promise_${method}")`.

## Implementation Plan

- **Module:** `src/codegen/expressions/call-namespace-static.ts` only.
- **Change:** the probe's existing `resolveF64VecArg` answer is kept. After the rollback, when it names an f64
  vector, the call is refused with
  `Codegen error: Promise.<method> over a number[] has no native lowering yet.` and returns an `externref`
  placeholder. This is the same refusal pattern the file uses for standalone `Reflect`. The refusal comes before
  `ensureLateImport`, so no host import is emitted.
- **Reuse:** no new predicate.
- **Targets:** every target. `gc` publishes no binary for this program before or after, so gc output stays
  byte-identical; only the gc diagnostic text changes (before/after above and in the PR).
- **Tests:** `tests/issue-7854-promise-combinator-number-array.test.ts`:
  - all four methods on `standalone`, `wasi` and `gc` give the named error and no `Promise_*`/#6979/#2961
    diagnostic;
  - `Promise<number>[]` and literal arguments still compile with no `Promise_*` import.
  - On base `src` the 12 refusal rows fail and the 6 controls pass.
- **Code-quality criterion:** one guard at the decision point, no duplicate predicate, and a comment that states why.

## Pending step: 4110 retarget (depends on the owner's decision about the host-only rows)

`tests/issue-4110-ir-fetch-all-parallel.test.ts` is not touched here. Five of its rows describe the unreachable
JS-host async lane and would stay red, and the pre-push hook runs the whole file. Once the owner decides about those
rows:

- Retarget the near-miss table (6 cases) and the fixed-point row to `standalone`, where their claims hold (measured
  2026-12-06).
- Move the ordinary-array near miss out of the table into its own row: "refuses the ordinary array near miss by name,
  off prepared ownership". It asserts this issue's named error, and that `fetchAllParallel` is not in `irFirstSkipped`.
- **Host-only rows for the owner, unchanged:**
  - "emits the exact owner and both helpers once with no direct body" (including the #6394 WAT pin);
  - "fans out before settlement and preserves Promise.all input order";
  - "keeps the named materializer and continuation targets stable after a later direct import";
  - "propagates the first aggregate rejection without settling the outer promise from the continuation";
  - "prepares unique string support used only in the post-await IR state". Its compile half holds on `standalone`
    (IR-emitted); its execution half needs the host imports.

## Follow-up

A native `Promise.{all,race,allSettled,any}` over `number[]`, linked to #2867 and #5197. R3-2's observable emitter
already boxes f64 slots (`boxF64Elements`, `__box_number`). The ordinary vector body
(`buildNativePromiseCombinatorVectorBody`) has no boxing arm; that is where the work is.

## Result

(pending)
