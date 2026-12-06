---
id: 7881
title: "`eval.call` / `eval.apply` lower to an `env::eval` import that bypasses the `deny` dynamic-code policy"
status: in-progress
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: ir-full-coverage
sprint: current
depends_on: [7865]
# 2026-12-06 (#7881): +1 line in extern-declarations.ts, the `eval` skip beside its host-free ambient-stub siblings; the file is at its ceiling.
loc-budget-allow:
  - src/codegen/extern-declarations.ts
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

Fix, standalone first. This is the plan:

- **Standalone (codegen).** On `--target standalone` / `wasi`, lower `eval.call` / `eval.apply` (and the `Function`
  forms that step 1 shows leaking) as `(0, eval)(s)` is lowered: indirect eval with the receiver ignored, through the
  `js2wasm:runtime-eval` namespace. That puts them under the policy the embedder links, and no ambient `env::eval`
  import is emitted. The change goes in the IR / shared lowering, not the frozen direct-AST path, wherever that seam
  allows it; if only legacy lowers these calls, the PR records why. The gate is the target, so JS-host (gc) output
  stays byte-identical.

**Needs the JS-host owner's OK (not the plan).** These close the hole on the JS host too. It is a `deny` hole in
existing code, a security fix rather than new host work, but each changes the JS-host lane:

- **A (gc codegen).** The same lowering on the JS-host targets. It changes gc bytes, limited to binaries containing
  these call forms, and the PR lists them.
- **B (JS-host runtime backstop).** `resolveDeclaredFunctionImport` (`src/runtime.ts`) never binds the ambient names
  `eval` or `Function` to the embedder's realm:
  - under `deny` the import throws `EvalError(DYNAMIC_CODE_DENIED_MESSAGE)`, by the same `withModuleTagThrow` route
    #7865 uses;
  - under the other policies it uses the linked `runtimeEvalProvider`;
  - without one it throws instead of returning `undefined`.

  No gc bytes change.

Constraints:
- Without the owner's OK, JS-host (gc) output stays byte-identical, and `src/runtime.ts` is not changed.
- Any deny path reuses `runtimeEvalImports` / `DYNAMIC_CODE_DENIED_MESSAGE` (`src/runtime/dynamic-code-policy.ts`) and
  adds no second deny message or stub.

## Acceptance criteria

- Standalone: every row of step 1 goes through the runtime-eval namespace. Under `deny` it throws the deny
  `EvalError`; under an allowing policy with a provider, it evaluates through the provider.
- JS host: unchanged (gc byte-diff identical) unless the owner approves A or B, after which the same rows hold there.
- Code quality: one deny path, shared with #7865. No per-name special case in `resolveDeclaredFunctionImport`
  beyond one set of reserved dynamic-code names.
