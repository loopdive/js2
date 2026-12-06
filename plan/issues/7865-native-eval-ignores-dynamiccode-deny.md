---
id: 7865
title: "dynamicCode: \"deny\" is not enforced: native runtime eval runs whatever policy buildImports is given"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: critical
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: ir-full-coverage
sprint: current
related: [6779, 6979, 7864]
---

# #7865 — `dynamicCode: "deny"` is silently ignored on the native eval path

## Problem

A security-relevant policy the embedder sets has no effect.

`buildImports(manifest, deps, pool, { dynamicCode })` documents `deny` (the default) as "fails closed" (`src/runtime.ts`,
`RuntimeOptions.dynamicCode`). Since #6979 S7, no WasmGC profile emits the host `__extern_eval` imports. Dynamic code goes
through the `js2wasm:runtime-eval` provider that the embedder links. `buildImports` only *validates* the policy
(`dynamicCodePolicy.resolveDynamicCodePolicy(options?.dynamicCode)`, with the comment "No env provider here consumes it
any more"). Nothing applies it.

Measured on 2026-12-06 at main `a4ad900ac`, gc target, interpreter provider, with the probe that produced #7864. With
`deny`, `hostEval` and the default alike:

- `(0, eval)("1+1")`, `new Function(...)` and direct `eval` all ran;
- `globalThis` writes persisted across calls.

The original test's row ("fail-closed host … `dynamic code generation is disabled`") passed only while the host imports
existed.

## Implementation Plan

To be designed by the owner of the runtime-eval boundary. The constraints:

- **Where.** The import object for `js2wasm:runtime-eval` is the enforcement point. `buildImports` already knows the
  policy. A `deny` call must give the module a `js2wasm:runtime-eval` namespace whose entries throw the documented
  error (`EvalError`-family, "dynamic code generation is disabled"). It must not leave the namespace to the embedder.
  Reuse the refusal provider's ABI (`buildRuntimeEvalRefusalProviderSource`) rather than a second stub set.
- **Composition.** An embedder that spreads its own provider over `buildImports`' result must not be able to bypass
  `deny` by accident. Decide and document one rule: either `buildImports` owns the namespace for every policy, or an
  explicit `runtimeEvalProvider` option is honoured only under a policy that allows dynamic code.
- **Policies.** Define what `hostEval`, `native` and `evaluator` mean now that no host import exists. Either map them to
  "link the native provider" or retire them, with the JS-host owner's agreement (#7866).
- **Tests.**
  - Under `deny`, indirect eval, direct eval and `new Function` all throw. Build the module from the #7864 source.
  - Under an allowing policy, the #7864 isolation rows pass.
  - A spread-override attempt does not bypass `deny`, or the rule is documented and tested.

Acceptance: no policy value is accepted and then ignored.
