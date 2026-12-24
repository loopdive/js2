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
| Honoured before | `ir`, `target`, `platform`, `fileName`, `define`, `resolve`, `externals`, `skipSemanticDiagnostics`, `optimize`, `preserveDebugNames`, `hostBridge: "off"`; `allowJs` (JavaScript is always allowed) |
| Honoured now, ignored before | `deferTopLevelInit`, `omitFunctionSource`, `propertyReadProfiling`, `enforceJsEarlyErrors`, `emitWat`, `emitWatOnlyFunctions`, `validate`; `nativeStrings`, `semanticProviders` and `hostAccelerators` get the ordinary path's check of removed values |
| Refused before | `sourceMap`, `wit`, `link`, `utf8Storage`, target `wasi` |
| Refused now, ignored before: linear memory | `abi: "c"`, `allocator` other than `bump`, `linearHeapAllocator: "malloc-v1"`, `linearExternImports`, `linearImportMemory`, `linearLinkedHeap` |
| … exports and linking | `hostBridge: "always"`, `exceptionKindExport`, `testRuntime`, `packageLinking: "separate"` and `"merge"`, `standaloneGlobalThisImport`, `standaloneScriptVarBindings`, `standaloneAllocationOwnerExport`, `standaloneMicrotaskNotifyImport` |
| … checks and source goal | `safe`, `hardened`, `strictJsSyntax`, a named `tsconfig`, `scriptGoal`, `entryScriptGoal`, `inferModuleStrictArguments: false` |
| … contradictions and removed options | `experimentalIR: false`, `directEval: "reified-host"`, `allowFs`, `standalone`, `wasi` |
| … the compiler's own builds | `externNativeTypes`, `externImportModule`, `importMemory`, `linkedPackageBindings`, `runtimeProvider`, `canonicalRuntimeTypes`, `sharedExceptionTag`, `exportsConsumedByWasm` |
| Left alone: hints and diagnostics | `moduleName`, `sourceMapUrl`, `trackIrOutcomes`, `entryDeclarations`, `emulateNode` (types only; the warning about `process` stays), `packageCacheDir`, `fast`, `simd` |
| Left alone: nothing to act on | `strictNoHostImports` and `runtimeEvalProvider` (the module imports nothing), `allowedGlobals`, `allowedExternMembers` (only with `safe`) |
| Left alone: switches inside the ordinary code generator | `disableIrFirst`, `honestAnyBoxing`, `unionAnyRep`, `useUsageInfer`, `oracleBackend`, `tag5ValueEqClassifier`, `fastStrictEq`, `undefinedSingleton` |

`strictJsSyntax` is refused although the Prepared compile knows it: with it, `return 1 +;` in a `.js` file was only a
warning. `enforceJsEarlyErrors` refuses that file.

Found, not fixed: without `enforceJsEarlyErrors`, `ir: true` compiles a `.js` file with a syntax error without any
message; the ordinary path refuses it.

`compileToObject` and `createIncrementalCompiler` still ignore `ir` itself, as `docs/cli.md` says.
