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
  the existing `removedSemanticProviderError` (same message `compile()`
  already gave for the wasi-loose case and the tests assert). Linear keeps
  ignoring it. The stale "planned js-string accelerator" wording of the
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
  `jsStringImports`, `programAbiStringConstantRef`), the four codegen readers
  that return the flag to IR (`number-format-native`, `temporal/native-helpers`,
  `stdlib-selfhost`, `ir-host-string-repeat`, `ir-prepared-free-functions`),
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

## Result

See the PR body for the measured numbers.
