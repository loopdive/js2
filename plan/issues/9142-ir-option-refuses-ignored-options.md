---
id: 9142
title: "`ir: true` refuses the compile options it cannot honour instead of ignoring them"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: api
language_feature: n/a
goal: ir-full-coverage
sprint: current
related: [8980, 8896, 7793, 8853]
loc-budget-allow:
  # 2026-12-24 (#9142): one line of --help under --ir.
  - src/cli.ts
  # 2026-12-24 (#9142): `rejectRemovedOptions`, moved from src/compiler.ts, which shrinks.
  - src/target-profile.ts
---

# #9142 — `ir: true` refuses the compile options it cannot honour

## Problem

`compile(source, { ir: true, target: "linear" })` ignored `abi: "c"`, `allocator` and the `linear*` options: the caller
got a module without the C ABI, the allocator, the imported memory or the linked functions, and no error. The door
(`src/ir-option/compile.ts`, #8980) refused four options by name and forwarded four. Of the others in `CompileOptions` it
read some and dropped the rest without a word, on both targets.

## Implementation Plan

- **Where:** a new module `src/ir-option/options.ts` holds one table over the option names. `requestErrors` in
  `compile.ts`, which already refuses, asks it. The two lists `REFUSED` and `FORWARDED` go.
- **Shape:** `Record<keyof CompileOptions, rule>`, so the type check fails for a new option without a row. A rule is
  `read`, `forwarded`, `no effect`, or a refusal with the accepted values and what to do instead.
- **Honour what costs nothing:** options that the Prepared compile already implements are forwarded instead of refused.
- **Measured first** (main e5d6d88621, both targets): a program for each option that could be forwarded, with and without
  the option; answers, exports, imports and size of the WAT compared.

Acceptance: each option is honoured, refused by name, or listed as without effect; defaults given explicitly compile to
the same bytes; the ordinary path is not touched. Code quality: no branch per option.

## Result

| Rule, same on `standalone` and `linear` | Options |
|---|---|
| Honoured before | `ir`, `wasmBranchProfile`, `target`, `platform`, `fileName`, `define`, `resolve`, `externals`, `skipSemanticDiagnostics`, `optimize`, `preserveDebugNames`, `hostBridge: "off"`; `allowJs` (JavaScript is always allowed) |
| Honoured now, ignored before | `deferTopLevelInit`, `omitFunctionSource`, `propertyReadProfiling`, `callTargetProfiling`, `truthinessProfiling`, `coldRegionProfile`, `fieldOrderProfile`, `experimentalCompactRecordParentCache`, `enforceJsEarlyErrors`, `emitWat`, `emitWatOnlyFunctions`, `validate`, `emulateNode` |
| Removed values throw as on the ordinary path, ignored before | `nativeStrings: false`, `semanticProviders`, `hostAccelerators`, `directEval: "reified-host"`, `allowFs`, `standalone`, `wasi` |
| Refused before | `sourceMap`, `wit`, `link`, `utf8Storage`, target `wasi` |
| Refused now, ignored before: linear memory | `abi: "c"`, `allocator` other than `bump`, `linearHeapAllocator: "malloc-v1"`, `linearExternImports`, `linearImportMemory`, `linearLinkedHeap` |
| … exports and linking | `hostBridge: "always"`, `exceptionKindExport`, `testRuntime`, `packageLinking: "separate"` and `"merge"`, `standaloneGlobalThisImport`, `standaloneScriptVarBindings`, `standaloneAllocationOwnerExport`, `standaloneMicrotaskNotifyImport` |
| … checks and source goal | `safe`, `hardened`, `strictJsSyntax`, a named `tsconfig`, `scriptGoal`, `entryScriptGoal`, `inferModuleStrictArguments: false` |
| … telemetry and the older path | `trackIrOutcomes`, `experimentalIR: false` |
| … the compiler's own builds | `externNativeTypes`, `externImportModule`, `importMemory`, `linkedPackageBindings`, `runtimeProvider`, `canonicalRuntimeTypes`, `sharedExceptionTag`, `exportsConsumedByWasm` |
| Left alone: hints and diagnostics | `moduleName` (the ordinary path names the file by it in messages, this one by `fileName` only), `sourceMapUrl`, `entryDeclarations`, `packageCacheDir`, `fast`, `simd` |
| Left alone: nothing to act on | `strictNoHostImports` and `runtimeEvalProvider` (the module imports nothing), `allowedGlobals`, `allowedExternMembers` (only with `safe`) |
| Left alone: switches inside the ordinary code generator | `disableIrFirst`, `honestAnyBoxing`, `unionAnyRep`, `useUsageInfer`, `oracleBackend`, `tag5ValueEqClassifier`, `fastStrictEq`, `undefinedSingleton` |

`strictJsSyntax` is refused although the Prepared compile knows it: with it, `return 1 +;` in a `.js` file was only a
warning. `enforceJsEarlyErrors` refuses that file.

Found, not fixed: without `enforceJsEarlyErrors`, `ir: true` compiles a `.js` file with a syntax error without any
message; the ordinary path refuses it.

`compileToObject` and `createIncrementalCompiler` still ignore `ir` itself, as `docs/cli.md` says.

## Review

A reviewer with fresh context found seven points, all fixed:

- `emulateNode` was listed as without effect, but `const n: number = process.env.X` fails with it on the ordinary path. It
  now reaches the type check.
- `trackIrOutcomes: true` gave no `irOutcomes`; it is refused.
- The message for the source goal said that every file is strict. A file without `import` and `export` is a script here.
- `docs/cli.md` says what is read of a `tsconfig.json`.
- `moduleName` names the file in the ordinary path's messages. The row says so; it is not honoured, because this path
  chooses the grammar by the file's extension, which a module name need not have.
- Removed options said "yet". `rejectRemovedOptions` (`src/target-profile.ts`) is the one check of both paths, and the
  sentence "does not support" is built in one place.
- The rows without effect are tested: on the ordinary path each leaves messages, result fields, exports, imports and
  declarations as they are, on the IR path all together leave the bytes. Two known
  differences: `moduleName`, and `disableIrFirst`, which drops the ordinary path's `irFirstSkipped` list.
