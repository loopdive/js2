---
id: 8082
title: "compileToObject has no standalone path (blocks slice 3 of #8057)"
status: done
created: 2026-12-16
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-8082
priority: high
horizon: m
feasibility: medium
task_type: feature
area: compiler
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8077, 8076, 4579]
# 2026-12-17 (#8082): binary.ts gains the relocation seam (5-byte padded index
# immediates + their offsets) that lets object.ts drop its ~900-line copy of the
# instruction encoder; compiler.ts gains the standalone compileToObject entry
# (it must call compileSourceSync, which lives there) and one pipeline flag.
loc-budget-allow:
  - src/emit/binary.ts
  - src/compiler.ts
---

# compileToObject has no standalone path (blocks slice 3 of #8057)

`compileToObject` (`src/compiler/output.ts`, `compileToObjectSource`) still
calls `generateModule` on the legacy gc/JS-host path and refuses
`target: "standalone"` ("unavailable until relocatable object emission
consumes the Prepared IR program"). Once slice 3 makes gc a compile error, the
relocatable-object API has no target left.

Blocking test (found by [#8077](8077-standalone-tests-half-a.md)):
`tests/error-reporting-catchpaths.test.ts` "anchors object emit throws in
compileToObject" is to stay on `target: "gc"` explicitly until this lands
(the pin is in #8077's hook-blocked patch, since that file's first case times
out on the loaded dev box).

## Implementation Plan

Project-lead decision (Thomas, 2026-12-16): **port** `compileToObject` to
standalone, do not retire it.

### Measurements (main f8bd650f, 2026-12-17)

- `compileToObject(src, { target: "standalone" })` and the default target
  refused with the "Prepared IR program" message;
  `tests/error-reporting-catchpaths.test.ts` "anchors object emit throws in
  compileToObject" failed on main for that reason.
- The gc route's objects were **not valid Wasm**:
  `new WebAssembly.Module(compileToObject(add, {target:"gc"}).object)` →
  `function index 2097202 out of bounds` for every probe (add, class, any==,
  try/throw). `src/emit/object.ts` was a 984-line second copy of the section
  writer and instruction encoder of `src/emit/binary.ts` that had drifted:
  no stable-handle resolution (exports, elements, start), no declarative
  element segment, no data/data-count sections, ~100 of the encoder's
  opcodes. The three `it.fails` rows of `tests/object-file.test.ts` (#8076)
  were this drift (an exported function never got `WASM_SYM_EXPORTED`
  because the export carries a stable handle).

### Target structure

1. **One encoder** (`src/emit/binary.ts`). `emitRelocatableBinary(mod)` runs
   the ordinary `emitBinary` path with body recording armed (the source-map
   recording context, which already tracks body offsets and disables the
   shared-array byte cache). Every function / global / tag / type index
   immediate goes through one helper (`indexImmediate`, plus
   `heapTypeImmediate` for s33 heap types, where only a concrete index is
   relocatable): unarmed it writes the same LEB as before, armed it writes a
   5-byte padded LEB (`WasmEncoder.u32Padded`) and records the
   code-section-relative offset. `emitBinary` output stays byte-identical.
2. **Object metadata only** (`src/emit/object.ts`, 984 → ~140 lines).
   `emitObject` = `emitRelocatableBinary` + the `linking` symbol table
   (functions, globals, tags in final index order; exports resolved through
   `resolveLayout`) + `reloc.CODE`. The duplicate encoder is deleted.
3. **One pipeline** (`src/compiler.ts`). Standalone `compileToObjectSource`
   calls the private body of `compileSourceSync` (`compileSingleSource`) with
   `relocatableObject` set on the `PipelineInput`; `runPipeline` passes it to
   `finalizePipelineModule` with the other encoding choices. The public
   `compileSourceSync` signature is unchanged. Same front end,
   codegen options, module finalization (`finalizeInternalGcProgram`,
   host-import gate, widening) and engine validation as `compile`; only step
   3 encodes with `emitObject` instead of `emitBinary`. When the public
   compile route moves to the Prepared program, objects follow with it.
4. **JS-host targets unchanged** (`src/compiler/output.ts`): the old legacy
   route is kept, renamed `compileHostObjectSource`, without the standalone
   refusal; it leaves main with gc in #8057 slice 3b.

Reuses: `emitBinary` section writer and instruction encoder, the source-map
body-recording context, `resolveLayout`, `compileSourceSync`/`runPipeline`/
`finalizePipelineModule`. Removes: the duplicate encoder in `object.ts`.

### Acceptance criteria

- Correctness: standalone objects are valid, instantiable modules with the
  same imports/exports as `compile`'s output; every relocation points at a
  5-byte immediate that decodes to its symbol's index; the object tests drop
  the `target: "gc"` pin and the three #8076 `it.fails` rows pass;
  `prove-emit-identity` reports all `emitBinary` hashes identical (gc,
  standalone, wasi, linear).
- Quality: no second encoder; one helper per immediate kind used at every
  site; no new host import; the pipeline difference is one flag at the
  encoding step.

## Result

- `emitBinary` byte identity: `npx tsx scripts/prove-emit-identity.mjs check`
  → IDENTICAL, 60/60 (file, target) emits (gc/standalone/wasi/linear).
- Unpinned from gc: `tests/object-file.test.ts` (and its three #8076
  `it.fails` rows now pass), `tests/issue-objemit-abstract-heaptype.test.ts`,
  `tests/issue-3525-public-prepared-driver.test.ts`;
  `tests/issue-4579-standalone-object-route.test.ts` now asserts the
  target-aware route instead of the refusal;
  `tests/error-reporting-catchpaths.test.ts` passes unpinned.
- Completeness: `tests/object-file.test.ts` decodes the code section with an
  independent spec-table walker (`tests/helpers/wasm-code-immediates.ts`) and
  checks, on a class program and a try/throw program, that every function,
  global, tag and type immediate (including typed block types and local
  declarations) is a 5-byte LEB with a relocation of the matching type, that
  their values equal the executable `compile` output's, and that each
  symbol-based relocation names a symbol of the matching kind. On the
  pre-review head this check found 2 (class) and 59 (try/throw) unrelocated
  type immediates (block types, typed locals).
- Relocatable sections: the code section only. Global initializers, element
  segments, start, export descriptors and the `call_indirect` table index are
  plain LEBs without relocations (follow-up
  [#8107](8107-relocatable-object-non-code-relocations.md)).
- The in-repo linker (`src/link`) cannot read these objects: `parseObject`
  fails with `Unsupported type form 0x50` on the GC type section (also for the
  gc target's objects). Included in #8107.
- Not covered: the JS-host route still emits invalid objects for some inputs
  (`__exn_render_prepare` cast mismatch from its option-less legacy codegen);
  it is removed with gc (#8057 slice 3b). `tests/linker-e2e.test.ts` stays
  `describe.skip` (unrelated, linear linker self-host).

## Review

Fresh-context adversarial review (2026-12-17): **pass with fixes**. Each
finding:

1. (must) Type immediates in blocks/local declarations not relocated —
   **fixed**: `encodeValType` ref/ref_null and block type indices go through
   `heapTypeImmediate`; local declarations are encoded inside the recording
   scope (shared `encodeLocalDecls`). `prove-emit-identity`: IDENTICAL 60/60.
2. Relocatable scope undocumented — **fixed**: `object.ts` header lists what
   is and is not relocated; follow-up #8107 filed.
3. `src/link` cannot read the objects — **fixed (documented)**: stated in
   Result and in #8107.
4. Weak tests — **fixed**: symbol-kind check per relocation, type relocations
   checked against an independent decode and the executable output,
   completeness check on a GC program, throw/try (tag) and module-global
   (global) programs.
5. Dead `RelocEntry` export — **fixed**: removed; `SymbolInfo` un-exported.
6. Positional boolean on `compileSourceSync`; flag in
   `PipelineOutputContext` — **fixed**: private `compileSingleSource`; the
   flag lives on `PipelineInput` and is handed to `finalizePipelineModule`'s
   encoding options, not the presentation context.
7. Re-resolving the layout and re-parsing the code section — **fixed**:
   `emitRelocatableBinary` returns `codeSectionIndex` (from a section counter
   on `WasmEncoder`) and the final `layout`; the LEB walker is gone.
8. Module state set outside `try`; redundant `recordBodies`/`relocations`
   pair — **fixed**: assignments inside `try`; one `BodyEncoding` mode
   (`plain` / `recorded` / `relocatable`). Also removed two unused locals
   (`sectionIdPos`, `lengthBefore`) in the code-section writer.
9. `prefix` duplicating `imports` — **fixed**.
10. gc route can return invalid modules — **fixed (documented)** on
    `compileHostObjectSource`.
11. `emitBinary` vs source-map encoding — **fixed**: test asserts the
    source-map binary is `emitBinary`'s bytes plus only the
    `sourceMappingURL` section.

Rebutted from the author pass (unchanged): the legacy JS-host object route in
`compiler/output.ts` keeps its own front end; it is deleted with gc in #8057
slice 3b.
