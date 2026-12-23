---
id: 8417
title: "The native runtime is written in neutral object operations"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: refactor
area: runtime, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8405]
related: [6708, 7354, 8380, 8381, 8432]
origin: "Steps 4 to 7 of #8379, the rewrite part"
# 2026-12-22: the frozen direct compiler converts the runtime's bodies where it takes them. The growth is one import line
# per file and the line breaks of the added calls; no function got a new branch.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/codegen/object-runtime.ts
  - src/codegen/async-scheduler.ts
  - src/codegen/async-frame.ts
  - src/codegen/closure-exports.ts
  - src/codegen/native-regex.ts
  - src/codegen/object-runtime-descriptors.ts
  - src/codegen/any-helpers.ts
  - src/codegen/expressions.ts
  - src/codegen/closed-method-dispatch.ts
  - src/codegen/expressions/builtins.ts
  - src/codegen/expressions/call-builtin-static.ts
  - src/codegen/expressions/calls.ts
  - src/codegen/expressions/new-builtin-globals.ts
  - src/codegen/generators-native.ts
  - src/codegen/json-codec-native.ts
  - src/codegen/native-strings.ts
  - src/codegen/regexp-standalone.ts
func-budget-allow:
  - src/codegen/object-runtime.ts::ensureObjectRuntime
  - src/codegen/registry/imports.ts::addUnionImportsAsNativeFuncs
  - src/codegen/async-frame.ts::ensureAsyncResumeFunction
  - src/codegen/closure-exports.ts::emitClosureMethodCallExportN
  - src/codegen/async-frame.ts::buildStateBody
  - src/codegen/object-runtime-descriptors.ts::buildObjectDescriptorHelpers
  - src/codegen/object-runtime.ts::fillApplyClosure
---

# #8417 — The native runtime is written in neutral object operations

## Problem

Linear memory refuses a program as soon as one of its runtime bodies holds a GC instruction. After #8380 only the string
family is neutral. #8379 planned the rest family by family. The operation set is complete since #8405, and each operation
stands for exactly one GC instruction, so the rewrite is mechanical and one script can do all of it.

## Measured (2026-12-22, branch of #8405)

202 files under `src/runtime`, `src/backend/wasmgc/{resources,lowering,async}` name `Instr` or a GC instruction. The script
converts all but 5 places. 844 type errors remain, almost all where GC code meets the runtime: the direct compiler
(`src/codegen`) and the WasmGC program passes (`src/backend/wasmgc/program`).

## Implementation Plan

### Target structure

- Every body builder of the runtime returns `NeutralInstr`. No module under `src/runtime` imports `Instr` or
  `neutralToGc`. The type checker then keeps GC instructions out.
- One-instruction helpers that arrange locals, constants and calls return `PlainInstr`, which GC code may use as it is.
- GC code that calls the runtime converts at the call, with two functions of `neutral-to-gc.ts`:
  - `neutralToGc(body)` for what the runtime returns;
  - `gcFragment(code)` for GC instructions handed into a neutral body. It is only a change of type. A neutral ledger refuses
    such a body by name, so it cannot reach linear memory.
- The Prepared path needs neither: the ledger resolves the bodies it is given.
- The files keep their names and places (see #8379): renaming would collide with the open runtime PRs.

### For branches that change the runtime

`node scripts/neutralize-runtime.mjs <files>` converts GC operations in place. On a conflict, take the branch's side and run
it on the file. It is removed with the rename of `src/runtime/wasmgc/`.

### Acceptance

- WasmGC output is byte-identical: `scripts/prepared-byte-identity.mts` (all programs), `scripts/prove-emit-identity.mjs
  check`, Acorn's standalone module.
- `grep` finds no GC instruction name and no `Instr` under `src/runtime`.
- Code quality: no body exists twice, no builder branches on the backend, `gcFragment` appears only in `src/codegen` and the
  WasmGC program passes.

## Result (2026-12-22)

- 206 modules converted. No module under `src/runtime` imports `Instr`, `neutralToGc` or `gcFragment`.
- Only `src/codegen` uses `gcFragment`. It converts with `neutralToGc` in 214 places. The direct path's IR lowering, the
  WasmGC program passes and the ledger use `neutralToGc` as well.
- `docs/architecture/neutral-object-operations.md` describes the layer and the script.
- An audit that compares a stored body with a fresh definition asks the ledger for the stored form
  (`PhysicalModuleReservations.storedBody`).
- A list or an instruction that a body uses twice stays one object in its GC form. The property-read fusion depends on it:
  with copies, one function of Acorn got two locals more.
- The promise bodies no longer take the initial `$bag` as a parameter. They ask `closureBagInitInstr`, the one place that
  knows it.
- WasmGC output is byte-identical to main `b96f08b9a0`: 805 Prepared programs, 45 direct emits, 40 string rows, and
  Acorn's standalone module (2,979,535 bytes, 23/23 files and 2/2 API cases).
- 19 test files and 2 helpers changed. Those that compared runtime bodies with GC instructions compare the GC form now,
  so they still pin the instructions.

### Review

A fresh-context review of `423c5159ad` asked for changes.

| Finding | Answer |
|---|---|
| `JSON.parse` of a text known at run time did not compile on the direct path; casts hid it from the type checker | Fixed. The casts are gone, the locals have their real type, a test compiles both forms, and the emit corpus has them |
| The job queue's global still started with a GC instruction | Fixed |
| The test read only `src/runtime/wasmgc` and no imports | It reads the resource, lowering and async layers too, and the imports |
| The conversion script stopped halfway on a file without an `Instr` import and did not name all it left | It converts everything before it writes, adds the import, and names every GC instruction left. It runs through all 206 old versions |
| `ifEmpty` needed `Instr` in the runtime | It is generic now |
| `catchAll` of `buildTargetTaggedTry` is dropped, and its overloads repeat it | It was so before. Removing it reaches seven files of the old host lane: #8432 |
| Unused imports, comments on the wrong import line, stale comments | Fixed |
| `fillOwnedFunction` accepted a definition whose body is a getter | Fixed: the body is converted after the check |
| Needless conversions in the direct compiler | Fixed in `async-frame.ts`. The others stay: they are one call each in frozen code |
