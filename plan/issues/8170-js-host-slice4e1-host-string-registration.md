---
id: 8170
title: "nativeStrings: false is a compile error; host-string registration and legacy codegen arms leave (slice 4e1 of #8057)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
assignee: ttraenkler/claude-s4e
priority: high
horizon: s
feasibility: hard
task_type: refactor
area: codegen, compiler, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8160]
related: [6979, 8146]
---

# #8170 — host strings, part 1: reject `nativeStrings: false`, drop the registration and the legacy arms

Row E of the slice-4 plan of [#8057](./8057-remove-js-host-mode-from-main.md),
first half (E1). After #8160 every WasmGC profile resolves
`nativeStringsRequiredByPolicy`, so `ctx.nativeStrings` was false only for an
explicit `nativeStrings: false`. Measured on main (a447ae8b9, 2026-12-19), that
option never produced a usable module:

| config | main result |
|---|---|
| `standalone` / default / `fast` / `hostBridge: "always"` / `utf8Storage` / `link` + `nativeStrings: false` | empty binary (`stdlib-selfhost: __str_trimStart needs string.len`) |
| `wasi` + `nativeStrings: false` | invalid Wasm (`__struct_field_names` type error) |
| `wasi` + `strictNoHostImports: false` + `nativeStrings: false` | compile error (#6979) |
| `linear` + `nativeStrings: false` | compiles; linear ignores the flag |

No internal caller passes `false` (`createCodegenContext` is built in one
place; the test262 worker, prepared toolchain and package linker only put the
flag in cache fingerprints).

## Implementation Plan

- `src/target-profile.ts`: on the WasmGC backend `nativeStrings: false` throws
  a target-neutral error ("nativeStrings: false (host strings) is not
  supported on the WasmGC backend …"; review finding 7), pinned once in
  `tests/helpers/removed-host-strings.ts` (`HOST_STRINGS_REMOVED`). Linear
  keeps ignoring it. The stale "planned js-string accelerator" wording of the
  native-first contradiction message goes.
- `src/codegen/context/create-context.ts`: `nativeStrings: true`; the field is
  typed `readonly nativeStrings: true` until the IR readers fold (E2).
- `src/codegen/registry/imports.ts`: `string_constants` import registration,
  its module-global index fixup, the #1058 deferred-constant batch,
  `addStringImports`, `addHostStringConstantGlobal` and the host Map-carrier
  probe go; `addStringConstantGlobal(s)` only records the inline-literal
  sentinel. Callers switch from `registerLateReadStringConstant` to
  `addStringConstantGlobal`.
- Every `ctx.nativeStrings` read under `src/codegen/` folds to `true`, and the
  host arm it selected is deleted: extern-class Set/Map/WeakMap/WeakSet/URL/
  TextEncoder registration, `__get_undefined` (`ensureGetUndefined` always
  answered `undefined`), the class-prototype CSV registration, the
  struct-field boolean/presence/name exports, `__date_format`, the host
  substring/prefix-suffix fast paths (`host-string-prefix-suffix.ts`), the
  `string_compare`/`String_fromCharCode`/`__extern_*` import pre-registration.
- Left for E2 (stacked PR): the IR host-string lane (`src/ir/**` readers,
  resolver `nativeStrings()`, provider-policy / manifest / host-capability
  `wasm:js-string` records, `char-code-at-helpers` host helpers,
  `jsStringImports`, `programAbiStringConstantRef`), the seven remaining
  `src/codegen/` reads of the flag (`number-format-native.ts:219`,
  `temporal/native-helpers.ts:51`, `stdlib-selfhost.ts:573`,
  `ir-host-string-repeat.ts:11`, `ir-prepared-free-functions.ts:783` and
  `:854`, `promise-combinators.ts:2270`),
  the legacy host arms still guarded only by the invariant string type-index
  checks (`anyStrTypeIdx >= 0` and siblings, ~85 sites, e.g. the host
  template/concat path in `string-ops.ts`), and removal of the field.
  `src/codegen/promise-combinators.ts` is untouched: its functions are pinned
  by source receipts (`tests/helpers/native-delay-combinator-source-receipts.mjs`).
- Code quality: deletion only; no new helper. Folds keep the surviving native
  arm in place; a constant-true predicate is deleted with its callers instead
  of kept (`toVecStringArmAvailable` excepted, see above); the dead
  `isDynamicCombinatorArgEligible` parameter goes.
- Tests: rows that compiled with `nativeStrings: false` or exercised host
  string-constant imports are removed (`issue-6715`, two `issue-4617` rows,
  `issue-3520`/`issue-4608` planner rows, two `issue-3521` lane rows, one
  `issue-7136` row); `issue-4396` turns its two known-failure rows into
  passing rejection rows and adds standalone/wasi rejection rows.

Acceptance: standalone/wasi/linear output byte-identical; ratchets green;
scoped tests show no new failure against main.

## Left for E2 (from the adversarial review)

- **Dead table entries kept for now.** `STRUCT_FIELD_ACCESSOR_KIND.has`/`.bool`
  (`struct-field-accessor-abi.ts`) have no producer, but
  `tests/issue-3520-struct-field-accessor-abi.test.ts` pins them (ordinals 2/3,
  stride 4). That file and `tests/issue-3520-data-struct-host-bridge-abi.test.ts`
  already fail 2 + 12 tests on main (85b0a12cb, measured 2026-12-19, same
  count on this branch), and the pre-push hook would require repairing every
  test in a touched file. E2 rewrites both files and deletes the two kinds.
  `DATA_STRUCT_HOST_BRIDGE_ORDINAL.structFieldNames` stays reserved: the host
  runtime (`src/runtime/host-bridge-authority.ts`) still binds bit 1 of the
  fixed two-slot table to `__struct_field_names`. E2 removes it with the
  runtime readers (`src/runtime.ts` `__struct_field_names`,
  `src/runtime/struct-reflection.ts`, `src/runtime/host-plain-copy.ts`,
  `__shas_`/`__sbool_` reads), which no longer have a producer.
- **Dead late-import-global guards.** Nothing inserts an import global after
  emission starts, so these re-reads and body registrations are inert:
  `statements/loops.ts` #5276 global re-read; `context/speculative.ts:145-155`
  (import-global rollback); `operator-assignment.ts` captured-global re-read
  (#2036 site); `calls-closures.ts:1037` module-index re-resolve;
  `property-access-dispatch.ts:1462/1528` and `call-tail-dispatch.ts:2241`
  pushBody-for-global-shift; `property-access.ts:3019` (#5169);
  `pendingInitBody` global-shift half; every "cached index must shift"
  discipline for globals (`vecOverlayStateGlobalIdx`, the `shiftGlobalIndices`
  consumers in `explicit-null-receiver.ts`, `object-literal-method-receiver.ts`,
  `define-rejection-channel.ts`, `for-of-destructuring.ts`,
  `array-prototype-borrow.ts`, `closures/apply-extras-tail.ts`,
  `coercion-engine.ts:304`, `expressions/runtime-eval-provider.ts:235`).
- **Constant branches.** `src/ir/integration.ts:8688`
  (`usesStringOp && !ctx.nativeStrings`) is constant false;
  `string-ops.ts` host template path reads the never-populated
  `jsStringImports` and always returns null.
- **Two message pins left on the old wording.** `tests/issue-3000-e.test.ts`
  ("host (externref): nativeStrings: false is rejected …") and
  `tests/issue-3518-string-repeat-ir.test.ts` ("refuses the host string_repeat
  provider …") still pin the pre-#8170 text. Both files already fail
  unrelated JS-target runtime rows on main (85b0a12cb: 1 + 2), so touching
  them makes the pre-push hook fail the push. They move to
  `HOST_STRINGS_REMOVED` with those rows' repair. Every other pin uses it.
- **Stale references to deleted functions in files this PR does not touch**
  (`addStringImports`, `fixupModuleGlobalIndices`, `shiftGlobalIndices`,
  `ensureGetUndefined`, `emitStructFieldNamesExport`):
  - src: `async-frame.ts:2482`, `async-scheduler.ts:4532`,
    `char-code-at-helpers.ts:28`, `emit/binary.ts:78,225`,
    `emit/resolve-layout.ts:18`, `ir/backend/contract.ts:233,249`,
    `ir/runtime/host-capabilities.ts:461`, `ir/runtime/manifest.ts:658,696`,
    `runtime/contracts/host-capability-schema.ts:114`, plus the guard files
    listed above;
  - tests: `issue-1175`, `issue-1525b`, `issue-1712-ifelse-global-shift`,
    `issue-1839`, `issue-2039-strflatten`, `issue-2811`,
    `issue-2918-promise-then-funcidx-shift`, `issue-3526-string-boundary-*`
    (charcodeat, eq, len, schema), `issue-6430-absent-field-empty-struct`,
    `issue-2029-error-subclass-get-undefined-standalone`, `issue-3031-proxy-apply`,
    `issue-1302`, `issue-1303`, `issue-1553d`, `issue-1690`,
    `issue-2563-privatefield-global-shift`, `issue-2869`,
    `issue-3921-shared-empty-vec`, `issue-5169-immutable-global-class-object`,
    `issue-5243-forof-assign-global-index-shift`,
    `issue-5276-for-head-module-global-stale-index`, `issue-779a`,
    `issue-6413-logical-or-assign-global-shift`, `stress/lodash-tier2`;
  - `scripts/oracle-ratchet-baseline.json:287` (a grant reason; main is its
    only writer).

## Result

See the PR body for the measured numbers.
