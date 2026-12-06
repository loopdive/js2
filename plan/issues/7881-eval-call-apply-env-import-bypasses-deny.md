---
id: 7881
title: "`eval.call` / `eval.apply` lower to an `env::eval` import that bypasses the `deny` dynamic-code policy"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: ir-full-coverage
sprint: current
related: [6779, 6979, 7865]
---

# #7881 — `eval.call` / `eval.apply` reach host eval under `deny`

## Problem

Found by the adversarial review of PR #7915 (#7865), finding M1. It already happens on main `98e072f2`; #7865 did not
introduce it.

- `eval.call(null, s)` and `eval.apply(null, [s])` are not classified as eval calls (`classifyEvalCallExpression`,
  `src/codegen/expressions/calls.ts`, knows only `eval(s)` and `(0, eval)(s)`). They are lowered as a call on an ambient
  declared function and become an `env::eval` import with `intent: declared_function`.
- `resolveDeclaredFunctionImport` (`src/runtime.ts`) binds that import to `deps.eval`.
- With `buildImports(r.imports, globalThis, …)` under the default `deny`, `eval.call(null, "globalThis.PWNED=1; 40+2")`
  returns 42 and sets `PWNED`: the host realm's eval runs.
- Without `deps.eval` it returns `undefined` silently instead of throwing.

So `deny` (#7865) stops every path through the `js2wasm:runtime-eval` namespace, but not this one.

## Implementation Plan

Measure first, on current main:

1. A repro test (`tests/issue-7881.test.ts`) under the default policy with `deps = globalThis`, one row each for:
   - `eval.call(null, s)`, `eval.apply(null, [s])`;
   - `Function.call(null, "return 1")`, `Function.apply(null, ["return 1"])`;
   - `eval.bind(null)(s)`.
   Record which rows reach the host and what import each binary links (`r.imports`).
2. Grep the codegen for every other path that emits an `env` import named `eval` or `Function`.

Fix, in the shape the measurement supports (preferred first):

- **A (codegen).** Route `eval.call` / `eval.apply` (and the `Function` forms that step 1 shows leaking) to the same
  runtime-eval lowering as `(0, eval)(s)`: indirect eval with the receiver ignored. This puts them under the namespace
  `deny` already guards. This change is in the IR / shared lowering, not the frozen direct-AST path, wherever that seam
  allows it; if only legacy lowers these calls, the plan records why.
- **B (runtime backstop, always).** `resolveDeclaredFunctionImport` must never bind the ambient names `eval` or
  `Function` to the embedder's realm. Under `deny` the import throws `EvalError(DYNAMIC_CODE_DENIED_MESSAGE)`, by the
  same `withModuleTagThrow` route #7865 uses. Under the other policies it uses the linked `runtimeEvalProvider`.
  Without one it throws instead of returning `undefined`.

Constraints:
- JS-host (gc) output stays byte-identical unless the change is A. If it is A, the gc diff is limited to the binaries
  that contain these call forms, and the PR lists them.
- The fix reuses `runtimeEvalImports` / `DYNAMIC_CODE_DENIED_MESSAGE` (`src/runtime/dynamic-code-policy.ts`) and adds
  no second deny message or stub.

## Acceptance criteria

- Every row of step 1 throws the deny `EvalError` under the default policy, and no host global is touched.
- Under `hostEval` with a provider, the same rows evaluate through the provider.
- Code quality: one deny path, shared with #7865. No per-name special case in `resolveDeclaredFunctionImport`
  beyond one set of reserved dynamic-code names.
