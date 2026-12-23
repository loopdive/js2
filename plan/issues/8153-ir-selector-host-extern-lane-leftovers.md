---
id: 8153
title: "Delete the IR's remaining host-extern leftovers: jsHostExterns selector lane, selector importedFunctions, host callback wrap arm"
status: ready
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
task_type: refactor
area: ir, compiler
language_feature: compiler-internals
goal: architecture
parent: 8057
depends_on: [8148]
related: [7091, 3214, 3526, 2856, 4521]
---

# #8153 — delete the IR's remaining host-extern leftovers

After [#8148](./8148-delete-ir-js-host-lane.md) no production caller builds a
JS-host IR compile. #8148 deleted the `ambient-host` imported-call source,
`prepareIrAmbientClassCallLowering`, and the #7091 platform-extern lane
(`platformExternClass` / `platformHostGlobal`, from-ast's
`platformExternAdmits` / `platformStringBoundary`). These mechanisms are still
in the tree because removing each one changes a test fixture, a gate's input or
a runtime-manifest contract, so each needs its own review.

## Leftovers

1. **Selector `jsHostExterns` option.** Production never sets it. Tests set it
   to `true`: `issue-3520-selection-identity` (3 sites), `issue-3214-callable-abi`
   and `issue-4521-legacy-caller-policy`; `issue-2856-extern-in-ir` sets it as
   a parameter. `scripts/check-ir-fallbacks.ts` passes `false`. Dependent code:
   - `src/ir/legacy-caller-policy.ts` (`jsHostExternsEnabled`,
     `demoteOnLegacyCallerPolicy`) and `src/codegen/ir-legacy-caller-abi.ts`'s doc;
   - `src/ir/capability.ts` `hostExternCapability(jsHost)` (always `defer`)
     and its callers in `select.ts`, `select-identity.ts`, `from-ast.ts`,
     `shared/contracts/ir-preparation-failure.ts`;
   - `select.ts`: `armHostGlobalResolvers`' live/deferred split,
     the `!jsHostExternsEnabled(...)` gates (standalone DOM arm, fallback return
     type, the widened number/string arm near the `jsHostExterns` comment).
2. **Selector `importedFunctions` option** with `certifyImportedIrCall` /
   `certifiedImportedHofCall` (`select.ts`, four call sites). Production stopped
   passing it in #8148 (it was set only on the platform lane), but
   `scripts/check-ir-fallbacks.ts` still passes it, so the fallback gate measures
   a selection production no longer makes. Deleting it moves that gate's
   buckets; the PR re-baselines with `check:ir-fallbacks -- --update` and
   states the moved buckets.
3. **`HostCallbackWrapPolicy.wrap: "host"`** (`src/runtime/contracts/provider-policy.ts`)
   with the `host.callback.wrap` provider (`src/ir/runtime/manifest.ts`,
   `src/ir/runtime/contracts/manifest.ts`, `intrinsic-preparation.ts`), the
   from-ast `-2` sentinel maker call through `HOST_CALLBACK_WRAP_CAPABILITY_RECORD`
   and `tests/issue-3526-f3s3-function-prototype-call-policy.test.ts`'s provider list.
   `integrationHostCallbackWrapPolicy` returns only `native-dispatch` or
   `unsupported` already.

## Implementation Plan

One PR per leftover, in order 3, 1, 2 (2 moves a gate and so goes last).
Each folds a constant into the module that owns it; no option or parameter
stays as a literal. Byte identity of standalone, wasi and linear output is the
correctness criterion for 1 and 3; for 2, `check:ir-fallbacks` moves only in
the direction of production's selection, and `check:ir-only` stays identical.
