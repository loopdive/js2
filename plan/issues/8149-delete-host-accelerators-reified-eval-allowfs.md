---
id: 8149
title: "Delete the host accelerators, reified-host direct eval and allowFs internals (slice 4b of #8057)"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
assignee: ttraenkler/claude-s4b
priority: high
horizon: m
feasibility: easy
task_type: refactor
area: compiler, runtime, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8146]
related: [8110, 6978, 6986, 1491]
---

# #8149 — delete the host-accelerator, reified-host and allowFs code

Slice 4b (row B) of [#8057](./8057-remove-js-host-mode-from-main.md). On main,
`hostAccelerators`, `allowFs: true` and `directEval: "reified-host"` only
reach a compile error (#8110), and #8146 closes the last internal path to a gc
profile. Everything behind those errors is dead.

## Implementation Plan

Keep the user-facing errors (`jsHostModeRemovedError` for `allowFs`,
`hostAccelerators` and now `directEval: "reified-host"`; the standalone
"Intl is not available" compile error). Delete the rest:

- **Accelerator modules** (deleted): `src/codegen/helpers/host-regexp-search.ts`,
  `host-date-parse.ts`, `host-intl-locale.ts`,
  `src/codegen/expressions/new-intl-host-bridge.ts`,
  `src/runtime/regexp-host-accelerator.ts`, `src/runtime/intl-host-accelerator.ts`.
  Their call sites fold to the native arm: `regexp-standalone.ts`,
  `native-regex.ts`, `regex-runtime/compiler.ts` (no host registration/wrapper),
  `call-namespace-static.ts`, `new-builtin-globals.ts` (native `__date_parse`
  only), `import-collector.ts` (no `__date_parse_host` / `__regexp_host_*`
  collection), `identifiers.ts`, `calls.ts`, `declarations.ts`, `new-super.ts`.
- **Intl**: `host-intl-classes.ts` becomes `intl-unavailable.ts` with only
  `rejectIntlWithoutHost` (the extern-class registration is gone);
  `hostIntlAvailable` is `backend !== "wasmgc"`; `hasHostAccelerator` goes.
  The error text names branch `js-host-mode` instead of advising a removed flag.
- **Policy**: `isRetiredEcmaScriptExternClass` and `buildHostImportInventory`
  lose their accelerator parameter (`registry/imports.ts`, `compiler.ts`).
  `classifyHostImport`'s accelerator parameter, `CompileTargetProfile.accelerators`
  and `HostAcceleratorFamily` stay: `adapter-manifest.ts` (row F) still reads them,
  and row G narrows the profile types.
- **Runtime**: `BuildImportsOptions.hostAccelerators`, the `__intl_*` /
  `__date_parse_host` / `__regexp_host_*` resolvers and the Intl marshalling
  wrapper go; the extern-class registry no longer binds host `Intl` constructors
  (nothing emits `Intl_*` imports any more).
- **directEval**: `CodegenOptions.directEval`, `ctx.directEvalMode` and the dead
  `hostRuntimeEvalVecTypeIdx` go; the `reified-host` arm in `calls.ts` folds.
- **allowFs**: `CodegenOptions.allowFs` / `ctx.allowFs` go; `call-identifier.ts`
  keeps the #1491 compile error and loses the `__node_fs_*` late import;
  `extern-declarations.ts` keys on `ctx.wasi`; `CapabilityTarget.allowFs` and the
  path-based `js-host-fs` provider go.
- Provider cache fingerprints (`test262-harness-provider.ts`,
  `temporal-provider.ts`) drop the always-empty `hostAccelerators` key.
- `string-ops.ts#emitNativeStringToHostExternref` (only user was the date
  accelerator) is deleted.
- `scripts/compiler-boundaries.json`: drop the deleted modules, rename the Intl one.

Code quality: deletions only; no new helper. The one rewritten function
(`noIntlMessage`) loses its two unreachable environment branches.

## Result

- `src/`: 35 files, +139 / −1,361 lines (net −1,222); whole PR (with tests and
  `compiler-boundaries.json`): +180 / −1,768.
- Standalone/WASI output byte-identical on seven probes (RegExp exec/replace,
  `Date.parse` / `new Date(str)`, `Intl.ListFormat` prelude, direct eval,
  WASI `writeFileSync`, `toLocaleString`/`localeCompare`), hashed against the
  base branch.
- Gates: typecheck, `check:dead-exports`, LOC/func budgets (also against
  `origin/main`), coercion sites, oracle ratchet (−1 `getTypeAtLocation`),
  compiler-boundaries inventory valid.
- Tests (Node 25), all green: `issue-6978-host-accelerators`,
  `issue-6986-intl-regime`, `issue-5355` (host cases deleted), `issue-5206` (host
  cases deleted, shadow case now a compile check), `issue-6839` (host case
  deleted), `runtime-host-eval-isolation` (reified-host lowering dropped),
  `issue-1491`, `issue-2647`, `issue-2634`, `issue-1772-*`, `issue-8110`
  (adds the reified-host rejection), `issue-1927`, `issue-6840`, `issue-8136`,
  `issue-6717`, `issue-6809`, `issue-6442`, regex/date suites.
- Already red on the base branch and unchanged: `issue-5381` (21 host-Intl
  rows), `issue-4577` (2 rows), `issue-4401` (`__exn` row), `issue-2678`
  (invalid-string row), `issue-2164-iso` (toJSON Invalid Date row).
