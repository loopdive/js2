---
id: 7865
title: "dynamicCode: \"deny\" is not enforced: native runtime eval runs whatever policy buildImports is given"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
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

**Approved by the lead (2026-12-06): the runtime layer only. The compile-time extension to gc is not taken (new JS-environment work).**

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

## Result

- **Shared ABI.** `src/shared/contracts/runtime-eval-abi.ts` holds the module name and the five provider export names.
  - The IR boundary plan's `PROVIDER_NAMES` and codegen's `RUNTIME_EVAL_IMPORT_MODULE` now read from it.
  - A test pins `instantiateRuntimeEvalNamespace`'s keys (in `scripts/`) to it. Scripts are plain `.mjs` and cannot
    import `src/*.ts`, so the plan's "re-export" is a pin test instead.
- **`runtimeEvalImports`** in `src/runtime/dynamic-code-policy.ts` builds the namespace, and `buildImports` spreads it
  into its result.
  - **`deny`:** stubs that throw `EvalError("dynamic code generation is disabled by the host")`, the wording #6779
    used. They go through `withModuleTagThrow`, so the program's own `catch` sees the error rather than letting it
    escape to the host.
    - The caught value has the right `name` and `message`.
    - It is not `instanceof` the module's `EvalError`, because host errors crossing into the module behave that way
      in general; the provider's own errors do the same.
  - **Any other policy:** `runtimeEvalProvider` when given; otherwise no namespace, as before.
- **`src/runtime.ts`** gains the `runtimeEvalProvider` option. `buildImports`' result type, which was written out
  twice, is now one `BuildImportsResult` type; that keeps the file within its LOC budget.
- **Tests.** `tests/issue-7865-dynamic-code-deny.test.ts`, 6/6:
  - the ABI pin;
  - under the default policy, and under an explicit `deny` even when a provider is given: indirect eval, direct eval
    and `new Function` each throw the deny `EvalError`, and the program can catch it;
  - an allowing policy links the given provider (the refusal provider, compiled in the test);
  - an allowing policy with no provider adds no namespace;
  - an unknown policy throws.
- **Migration.**
  - `tests/issue-2960.test.ts` passes its refusal provider through `runtimeEvalProvider` under `dynamicCode: "native"`
    instead of assigning the namespace after `buildImports`.
  - `tests/issue-4162.test.ts`'s row "host-lane binaries are untouched — no namespace is invented" asserted that
    `buildImports` adds no runtime-eval namespace. Under `deny` it now always supplies the stubs, so the row asserts
    the seam's actual contract: `instantiateTest262Module` leaves those deny stubs in place and attaches no provider
    to a binary that does not import one.
  - The test262 import object runs under `hostEval` and assigns its provider after `buildImports`. That is an allowing
    policy, so it needs no change.
- **Other files.** Every root test file that mentions the runtime-eval module or `dynamicCode` was run: 74 files.
  - 23 of them, the ones that differed from main's red list or that the first pass did not reach, were run on main
    `98e072f2` and on head with `JS2WASM_EVAL_ENGINE=interpreter` (CI's engine). None fails more on head.
  - The rest match main's red-list counts, or fail identically on main in this container (QuickJS not built,
    test262-fyi data not checked out).
- **gc A/B against main `98e072f2`:** sample byte-diff IDENTICAL (2226 binaries), and `check:prepared-bytes`
  identical (805 programs).
