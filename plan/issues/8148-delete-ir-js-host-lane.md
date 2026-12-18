---
id: 8148
title: "Delete the IR's JS-host lane: legality projection, platform externs, host Date/RegExp capabilities, wasmgc:host Prepared arms (slice 4c of #8057)"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
assignee: ttraenkler/claude-s4c
priority: high
horizon: s
feasibility: hard
task_type: refactor
area: ir, compiler
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8146]
related: [8110, 7091, 3657, 3214, 8153]
---

# #8148 — the IR no longer carries a JS-host lane

Slice 4c (row C of the slice-4 plan) of
[#8057](./8057-remove-js-host-mode-from-main.md). After #8146 no compile can
build a profile with `target: "gc"` or `environment: "javascript"`, so on the
IR side `allowHostImports` / `jsHostExterns` are always false and every
Prepared arm that needs `backend: "wasmgc"` with `target: "host"` is
unreachable. Prepared `target: "host"` with `backend: "linear"` is the live
linear backend and is kept everywhere.

## Implementation Plan

Target structure: one new module, `ir/calendar-resolvers.ts` (below). Each
deletion folds a constant into the module that owned it; a parameter or option
that became constant is removed, not passed as a literal.

- `ir/backend/legality.ts`: `IrBackendTargetProfile` loses `allowHostImports`
  and `nativeRegimeInJs`; `target` is `CompileTargetProfile["target"]`. The
  `projectIrBackendTargetProfile` projection (gc → standalone) folds into
  `irBackendCapabilityQuery`. Capabilities `host-date-snapshot`,
  `host-regexp-constructor` and `host-dynamic-method-call` are deleted; the
  arms that read `!allowHostImports` / `nativeRegimeInJs` lose the term.
- `ir/host-extern.ts`: the #7091 platform-extern lane
  (`irPlatformExternClassPredicate`, `makeIrPlatformGlobalUseProbe`,
  `irTypeHasPlatformDeclaration`) and the #3657 ambient class-call resolver
  are deleted; their consumers in `codegen/index.ts`,
  `ir/integration.ts`, `ir-overlay-finalize.ts`,
  `multi-prepared-callable-orchestration.ts` and `select.ts` fold.
- `codegen/index.ts` and `ir/integration.ts`: `jsHostExterns` /
  `hostExternSurface` go. With them the overlay's `importedFunctions`
  option (only ever set on the platform lane), the multi-source
  `hostImportedFunctions` chain, `functionBodyHasUnsupportedImportUse` and the
  #3214 module-import certification branch of
  `ir-imported-call-planning.ts` (plus `makeIrFeaturePlanIdentity`) become
  dead and are deleted.
- Calendar: `ir/calendar-selection-support.ts` duplicated
  `planIrCalendarResolvers` (`codegen/calendar-codegen-planning.ts`). The
  duplicate is deleted; both planning sites ask `planIrCalendarResolvers`,
  which loses its `jsHostExterns` / host-snapshot parameters and moves to
  `ir/calendar-resolvers.ts` so `ir/integration.ts` does not gain a codegen
  import (the `check-ir-layering` ratchet). The selector's
  `new Date` target refusal reads the snapshot resolver's presence instead of
  the deleted capability.
- `ir/regexp-literal-admission.ts`: `hostRegExpBuilt` and the host
  constructor arm go; `select.ts`'s `hostRegExpUnavailable()` was constant
  true.
- Prepared: `source-dynamic-contracts.ts`'s `"host-async"` lane (reachable
  only on wasmgc) becomes a boolean native-lane predicate;
  `program-source-units.ts`'s `preparedAsyncAwaitSite` loses its wasmgc:host
  `checkerAny` arm; `program/host-number-boundary-setup.ts` keeps only the
  demand check (the host `number.box` import plan is gone, and with it
  `PhysicalSetupPlan.hostNumberBoundary`); `compiler/ir-program-presentation.ts`
  drops the wasmgc:host "mixed" (Promise) presentation checks — a Promise
  result records the `mixed-projection` gap, as every live projection already
  did.

Code-quality acceptance: no duplicate left behind (the calendar duplicate is
folded), no dead parameter (`nativeBufferSurfaceCapability` loses its
`jsHost` flag), sizes only shrink.

Not removed, deliberately:

- `program-source.ts` `allowHostExterns: policy.target === "host"` and
  `allowBuiltinMapExtern`: live on the linear Prepared backend.
- `program/host-async-dynamic.ts`, `prepared-async-frame-layout.ts` host mode
  and the Prepared host async-frame planner/backend resource
  (`prepared-async-frame-plan.ts`, `backend/wasmgc/resources/prepared-async-frame.ts`,
  `program-frames.ts` async branch, `async-frame-setup.ts` `frames`): the host
  frame contract is the base type of the native frame contracts, so removing
  it is a contract restructure of its own. On every live projection the host
  planner already refuses at its first check
  (`async frames do not support <backend>:<target>`).
- The selector's remaining host-extern lane (`jsHostExterns` option,
  `legacy-caller-policy.ts`, `capability.ts` host rows, the selector's
  `importedFunctions` option) and the `HostCallbackWrapPolicy` `host` arm:
  no production caller sets them any more, but tests, the fallback gate and
  the runtime manifest still do. Listed in
  [#8153](./8153-ir-selector-host-extern-lane-leftovers.md). The
  `ambient-host` imported-call source, `prepareIrAmbientClassCallLowering`
  and the #7091 `platformExternClass` / `platformHostGlobal` lane are deleted
  here (review finding 2). The Promise-delay `host-executor` projection:
  follow-up.
- `ir/runtime` `host-wasmgc` async runtime attachment and the wasmgc:host
  runtime projection: follow-up.

`host-number-boundary-setup.ts` keeps its path: the compiler-boundaries gate
treats removing an active-layer entry as a demotion.

## Result

- Net −1,189 LOC in `src/` and `scripts/` (23 files, +174 / −1,363); tests −23.
- Typecheck, `check:dead-exports`, LOC/func budgets, coercion-sites,
  oracle ratchet, `check:compiler-boundaries --mode inventory`: pass.
- `check:ir-fallbacks`: OK, no bucket moved. `check:ir-only`: READY,
  identical to the base.
- Byte identity: 26 probe sources × 7 configurations (standalone, wasi,
  linear, standalone fast, and the Prepared path on standalone, wasi and
  linear) compiled with the base (`claude/js-host-slice4`) and this branch:
  182/182 identical (134 binaries, 48 identical refusals).
- Tests: 112 files (every test importing a changed module, plus all
  `tests/*linear*`) and 9 more (#3214, #3657, #4576, #7117, #7119, #7274,
  #7364, #7833, #8050) run on this branch and on the base: identical failure
  sets, except `issue-3525-prepared-finalization-descriptors`, whose fixture
  built a wasmgc:host async presentation through the direct API; it now builds
  a standalone detached presentation and passes 5/5.
  `issue-3529-selector-preclaim` drops a combination production never built
  (a snapshot resolver with the capability answering false);
  `issue-3529-integration-preflight` and `issue-7375` drop the rows of the
  deleted capability / profile fields, and `issue-7375` its "JS environment"
  row (that environment is gone; the default is standalone). The pre-push hook
  runs every touched root test, so the three `issue-3529-integration-preflight`
  rows that are red on the base are pinned `it.fails` under #8117.
- Pre-existing failures (same on the base): `issue-2856-extern-in-ir`,
  `issue-2856-module-bindings`, `issue-2972`, `issue-3288`,
  `issue-3497-linear-jsdoc-landing-signatures`,
  `issue-3500-linear-ir-recursive-call-graph-type-evidence`,
  `issue-3518-checked-delay-combinator-reservations`,
  `issue-3518-native-vector-resources`, `issue-3518-string-repeat-ir`,
  `issue-3527-linear-suspension-preparation`,
  `issue-4565-wasi-dynamic-writesync-linear-memory`, `issue-5164-comma-and-in`,
  `issue-6893-linear-ir-read-forwarding`, `issue-7091-ir-platform-externs`,
  `issue-7375` (JS-environment row), `issue-7486-kind-abort-sites`,
  `issue-3529-integration-preflight` (3 rows), `issue-7106-regexp-literal-host-free`
  (3 rows), `issue-3214-imported-hof`, `issue-3214-void-host-callback`,
  `issue-4576-standalone-dom-builtins`, `issue-7274-ir-native-arraybuffer`
  (test262 checkout absent), `issue-7833-prepared-export-function-carrier`.
