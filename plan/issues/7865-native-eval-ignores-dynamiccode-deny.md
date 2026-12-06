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

## How embedders link the provider today (2026-12-06)

- `scripts/test262-import-object.mjs` sets `importObj["js2wasm:runtime-eval"] = instantiateRuntimeEvalNamespace(...)`
  itself and runs under `dynamicCode: "hostEval"` (`TEST262_DYNAMIC_CODE_POLICY`).
- Root tests (`issue-1102`, `issue-2928-*`, `es5-*`, `runtime-host-eval-isolation`) spread a provider namespace next to
  `buildImports(...)` and pass no policy, which means the default, `deny`.
- `buildImports` never adds a `js2wasm:runtime-eval` namespace. Without one from the embedder, instantiation fails with
  a link error, not the documented "dynamic code generation is disabled".

So enforcing `deny` (the default) where it stands today would break every embedder that links a provider without
naming a policy. The enforcement point has to move into `buildImports`.

## Implementation Plan

**Proposed. Needs the lead's go-ahead, because it changes the runtime API and touches other lanes' harnesses.**

1. **`RuntimeOptions.runtimeEvalProvider`** (`WebAssembly.Module`, or the QuickJS bundle descriptor). `buildImports`
   always returns a `js2wasm:runtime-eval` namespace:
   - **`deny` (default):** stubs with the provider ABI (`__runtime_indirect_eval`, `__runtime_direct_eval`,
     `__runtime_new_function`, `__runtime_script_eval`, `__runtime_apply_interpreted`). Each throws
     `EvalError("dynamic code generation is disabled")`. This replaces today's link error, so it fails closed with the
     documented error.
   - **An allowing policy (`hostEval`, `native`):** `instantiateRuntimeEvalNamespace(runtimeEvalProvider)` when a
     provider is given. Without one, the namespace is omitted, as today.
   - **`evaluator`:** settled with #7866, which retires it.
   - **The ABI list:** move `instantiateRuntimeEvalNamespace`'s export list out of `scripts/runtime-eval-provider.mjs`
     into `src/runtime/` and have the script re-export it, so the stubs and the real namespace share one list.
2. **Migrate the callers** above to pass `runtimeEvalProvider` with an explicit allowing policy instead of spreading.
   A spread after `buildImports` can still override the namespace, because JS cannot prevent that, so document the
   option as the only supported way to link a provider.
3. **Tests (`tests/issue-7865-dynamic-code-deny.test.ts`):**
   - under default `deny`, with `runtimeEvalProvider` given, indirect eval, direct eval and `new Function` each throw
     `EvalError` "dynamic code generation is disabled";
   - under `hostEval` with a provider, the #7864 isolation rows pass;
   - an unknown policy still throws.

Acceptance:
- no accepted policy is silently ignored;
- the migrated callers keep their verdicts (test262 standalone lane unchanged);
- gc output byte-identical, since this is runtime only.
