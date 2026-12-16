---
id: 7866
title: "Retire the Node eval Worker and the `evaluator` dynamic-code policy: no compiled module reaches them"
status: blocked
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: runtime
goal: ir-full-coverage
sprint: current
related: [6979, 6790, 7864, 7865]
---

# #7866 — Retire the eval Worker / `evaluator` policy (JS-host code; waits on its owner)

## Problem

`src/runtime-node-eval-worker.ts` (`connectNodeEvalWorker`, 8c18f7abac) and the `evaluator` policy with
`RuntimeOptions.dynamicCodeEvaluator` (`src/runtime.ts`) served the host `__extern_eval`, `__extern_direct_eval` and
`__extern_new_function` imports. #6979 S7 removed those imports from every WasmGC profile. `buildImports` now only
validates the policy (`src/runtime.ts`, "No env provider here consumes it any more"), so on a compiled module's eval
path the Worker and the evaluator are dead.

Remaining references, found by grep on 2026-12-06:
- `tests/fixtures/node-eval-worker.mjs`;
- `tests/issue-6790-runtime-registries.test.ts`;
- the public option types.

#7864 already stopped `runtime-host-eval-isolation.test.ts` from using them.

## Implementation Plan

This is JS-host code. Per the standalone direction, it is not deleted opportunistically, so this issue **proposes**
retirement and waits for the JS-host owner's go-ahead (`status: blocked`).

- Confirm no other caller: the npm-compat and dogfood harnesses, and embedder docs.
- Delete `src/runtime-node-eval-worker.ts`, `tests/fixtures/node-eval-worker.mjs`, the `evaluator` policy and
  `dynamicCodeEvaluator`. Keep `deny`. This issue decides what the remaining policy values (`hostEval`, `native`, `compat`) mean: #7865
  only enforces `deny` and links `runtimeEvalProvider` for the others, and defers their names here.
- Rewrite or drop the `issue-6790` rows that test Worker handle release.
- Rewrite `tests/issue-6779-eval-policy.test.ts`. On main it fails 10 of 11 rows (checked on `98e072f2`, 2026-12-06):
  - Blocks (b) to (d) test `hostEval`'s and `compat`'s fallback to the host realm's `eval` / `Function`. #6979 S7
    removed that fallback, and with no `runtimeEvalProvider` those policies leave `js2wasm:runtime-eval` unlinked
    (`LinkError` at instantiate). They test whatever this issue decides the policies mean.
  - On main all 10 failures share one cause: `js2wasm:runtime-eval` is unlinked
    (`Import #21 ... module is not an object or function`), block (a) included. After #7865 (PR #7915) links the
    namespace under `deny`, block (a) instead fails because it reads raw `instance.exports`, so it sees the
    `WebAssembly.Exception` that carries the `EvalError`. Instantiating through `wrapExports(instance, { signatures: compiled.exportSignatures })` makes it pass
    (review of PR #7915, M2). The same `deny` behaviour is covered by `tests/issue-7865-dynamic-code-deny.test.ts`.
  - The pre-push hook runs a changed test file in full, so this file can only change once all its blocks pass.
- Fix the `directEval` doc comment in `src/index.ts` (it still describes `env::__extern_direct_eval`). Decide
  whether `"reified-host"` keeps a reason to exist: #7864 runs the isolation rows under it, and it still emits a
  different binary.
- Keep gc output byte-identical. This is runtime-only, with no codegen change.

Acceptance:
- the evaluator API is gone or deprecated in one documented step;
- no test or harness imports the Worker;
- `check:dead-exports` is clean.
