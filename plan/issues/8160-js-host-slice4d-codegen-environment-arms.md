---
id: 8160
title: "Delete the codegen's JS-environment arms: hostFreeEnvironment, jsValueBoundary and the boundary-object MOP wiring (slice 4d of #8057)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
assignee: ttraenkler/claude-s4d
priority: high
horizon: s
feasibility: hard
task_type: refactor
area: compiler, codegen
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8148]
related: [8146, 8147]
---

# #8160 — the codegen no longer branches on a JavaScript environment

Slice 4d (row D of the slice-4 plan) of
[#8057](./8057-remove-js-host-mode-from-main.md). Since #8146,
`resolveCompileTargetProfile` builds only `environment` `"wasi"`, `"none"` or
`"unknown"` (linear), and `hostValueInterop` is `"enabled"` (only for
`hostBridge: "always"`) or `"off"`. So in the codegen:

- `hostFreeEnvironment(ctx)` (`environment !== "javascript"`) is always true;
- `jsValueBoundary(ctx)` (`hostValueInterop === "required"`) is always false;
- every `environment === "javascript"` arm is dead.

`hostValueInterop: "enabled"` (the test262 worker, prepared-toolchain) stays
live: `ctx.emitHostBridge` still reads it, unchanged.

## Implementation Plan

Inline the two predicates' constant value, delete each arm that becomes dead,
then delete what that leaves without a caller. Parameters and options that
become constant are removed, not passed as literals.

- `src/codegen/context/types.ts`: delete `hostFreeEnvironment` and
  `jsValueBoundary`; drop `needsInitMarshalHelpers`.
- Selection options (`src/ir/module-bindings.ts`, `src/ir/generator-selection.ts`,
  callers in `src/codegen/index.ts`, `src/ir/integration.ts`,
  `src/ir/program-source-units.ts`, `src/ir/backend/linear-integration.ts`):
  `bigIntOperandOption(checker)` loses its always-true flag;
  `generatorSelectionOption(hostFree)` is deleted and its callers set
  `refusesGeneratorFunctions: true` directly. `nativeNumericDomains` stays a
  resolver capability (the Prepared resolver does not set it) and answers
  `true` on the ordinary pipeline.
- JS value bridge (all were no-ops or dead arms once `jsValueBoundary` is
  false): `ensureNativeStringBoundaryBridge` and its eleven callers,
  `hostStringBridgeUsable`, `growStrMemFor`, `emitHostExternrefToNativeString`,
  `marshalRegimeCryptoUuid`, `recordExportListSignature`,
  `usesJsEnvironmentPlatformGlobal`, `exposeClosureResultProbes`,
  `hostReceiverMiss` (closure bags), `closureDispatchParamType`, the
  `__unwrap_for_wasm` facade arms (closure exports, dynamic call ladder,
  closure method arguments), the tag-6 host-ref arm in `dyn-ops.ts`, the host
  console capability and the `console_*` import registration.
- Boundary-object MOP (`__boundary_object_*`): the registration block in
  `ensureObjectRuntime` and the export block at its end are dead, so every
  arm keyed on those imports goes, in `object-runtime.ts` and the helper
  modules it feeds (`object-runtime-prototype.ts`,
  `object-runtime-descriptors.ts`, `object-runtime-enumeration.ts`,
  `carrier-bag-delete.ts`, `standalone-link-boundary.ts`,
  `runtime/wasmgc/values/object-get-bodies.ts`), plus
  `ensureBoundaryCallableKind` / `ensureNativeProxyRuntime`, the boundary
  arms of `call-builtin-static.ts` (integrity) and
  `call-namespace-static.ts` (Reflect), and the reflect target guard's
  admission option. The two enumeration index lists were now equal and
  become one (`linkPeerKeysIdxs`).
- Environment arms: `async-activation.ts`, `async-frame.ts` (settled-await
  elision), `extern-declarations.ts`, `object-proto-name-in.ts`,
  `helpers/loose-equality-to-primitive.ts`, `helpers/ir-native-console.ts`,
  `declarations/ir-dynamic-parameter-abi.ts`,
  `declarations/ir-native-numeric-field.ts`, `import-collector.ts`,
  `builtins.ts` (console), Date clocks in `call-namespace-static.ts` and
  `new-builtin-globals.ts`, `property-access-dispatch.ts` (`process.*`,
  `import.meta.url`), `type-coercion.ts:925`, `case-convert-native.ts`,
  `async-scheduler.ts` (promise boundary notifications),
  `ir-async-runtime-adapters.ts` (the host-adapter census, renamed
  `materializePreparedAsyncRuntime`), `regex-runtime/linear-search.ts`,
  `symbol-native.ts:132` and `vec-access-exports.ts:1547` (the
  `hostValueInterop !== "off"` conjunct equals `ctx.emitHostBridge`).
- The JS-host replay grow (`buildOrdinaryObjectGrowBody`,
  `buildOrdinaryObjectReplayGrowDefinition`) is deleted (#8043 said: delete it
  when the JS-host lane is retired).
- Files deleted: `codegen/init-marshal-helpers.ts`,
  `codegen/helpers/native-string-memory-reader.ts`,
  `codegen/expressions/import-meta-url-native.ts`,
  `codegen/expressions/host-call-fallback.ts`,
  `shared/contracts/hosted-case-tables.ts` (all `mixed-needs-split` or
  `foundation` inventory rows, none an active layer entry). The standalone
  case tables were delta-encoded against the hosted ones;
  `scripts/gen-case-tables.mjs` now writes them in full (regenerated with
  Node 25 / Unicode 17.0; values identical, checked by import).
- Not in this slice: row E (`nativeStrings: false`, `wasm:js-string`, the
  "host lane" comments), row G (`runtime.ts` resolveImport arms,
  target-profile type narrowing). For row G: with
  `codegen/init-marshal-helpers.ts` deleted, `src/runtime/init-marshal-registry.ts`
  may have no emitter left; check whether any compiled module still registers
  the start-section marshalling helpers before keeping it.

Code-quality acceptance: no new helper; each deleted arm takes its now-unused
parameters, fields and imports with it; no literal `true`/`undefined` left
standing in for a removed option.

## Result

- Byte identity: 36 + 28 sources × 12 configurations (standalone, wasi,
  linear, standalone fast, standalone `hostBridge: "always"`, wasi
  `hostBridge: "always"`, wasi `strictNoHostImports: false`, default target,
  Prepared standalone / wasi / linear / `hostBridge: "always"`): 756/756
  digests identical to the #8148 head (631 compile, 125 identical errors).
- Gates: typecheck, lint, `check:dead-exports`, `check-ir-layering` (96 → 95
  import lines), `check:ir-fallbacks`, `check:compiler-boundaries:inventory`,
  LOC / function budgets (also against `origin/main`), coercion sites
  (`__unbox_number` −1, `__any_eq` −1), oracle ratchet (`getTypeAtLocation`
  −2): all pass.
- Tests: 342 test files (every file importing a changed module, plus
  `issue-5385-test262-native-lane`, `issue-6946-keys-leak`,
  `issue-1058-runtime-namespace-member-call`), run on this branch and on the
  #8148 head. Apart from the two files below, the failure sets are
  identical (all pre-existing on the base).
  - `issue-4104-ir-async-plan-runtime-consumer`: import renamed to
    `materializePreparedAsyncRuntime`. Four cases that exercised the deleted
    host-adapter materializer (seven `env.Promise_*` imports) were removed;
    all already failed on the base, because no target can select a host
    async runtime. The census case now checks owner validation with native
    attachments and that a host runtime is refused, without allocation, on
    the default, standalone, strict no-host and linear contexts. 13/13 pass.
  - `issue-7135-native-dynamic-in`: dropped the `environment: "javascript"`
    row, a profile that can no longer be built, and the environment column
    the predicate no longer reads. That folds the WASI externref row into the
    standalone one: the predicate no longer reads the environment, so the two
    rows were the same case.
  - `issue-4104-ir-async-plan-runtime-consumer`: the deleted host-adapter
    "scans semantic async states" case is ported to a native (standalone)
    preparation, keeping its control check that the same body as an ordinary
    function is `blocked` with `implicit-support-reference-unavailable`.
  - `issue-7136-native-dynamic-console`: dropped the vacuous "JavaScript
    environment" row. The provider fixture used `environment: "standalone"`,
    which no profile builds, so the two "available sink" rows were red on
    main; it now uses `"none"` (and `"wasi"` for the WASI rows) and all 71
    rows pass.
  - `issue-6685` still names `hostFreeEnvironment` in a comment; it is left
    alone because two of its JS-environment rows are red on main and the
    pre-push hook would run the whole file.
- Adversarial review follow-up: the `__boundary_object_*` registration was
  the only one (nothing in `src/codegen`, `src/runtime` or the linked-provider
  path registers those names), so the arms that looked them up were dead
  too: the closure-apply arm (`object-runtime.ts`), the typeof callable-kind
  bit, the `Reflect.construct` IsConstructor arm, the Proxy construct
  callability test, `__extern_get_idx`'s `foreignIndexedGet` and the
  iterator's `boundaryHostObjects`. Both option fields are gone, and
  `constructBoundaryPairs` became `constructPeerPair` (one family).
- Equivalence: `SHARD=1..8/8 node scripts/equivalence-gate.mjs`, all eight
  shards "No new equivalence regressions".
