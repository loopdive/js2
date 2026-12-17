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
   is `compileSourceSync(…, relocatableObject = true)`: the same front end,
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
- Not covered: the JS-host route still emits invalid objects for some inputs
  (`__exn_render_prepare` cast mismatch from its option-less legacy codegen);
  it is removed with gc (#8057 slice 3b). `tests/linker-e2e.test.ts` stays
  `describe.skip` (unrelated, linear linker self-host).

## Review

The fresh-context adversarial review agent could not be started in the
authoring session (no subagent tool; the `claude` CLI is not signed in
there). The author's rubric pass fixed: source-map-only names on the shared
body-recording path (`BodyRecordingContext`, `encodeRecordedFunction`;
the 376-line `emitBinaryWithSourceMapUnguarded` keeps its name so its
function-budget key stays grandfathered), a one-field wrapper interface (now a `relocationSink`
armed and cleared with `layout`, the file's existing per-emit state pattern), a second pass computing symbol
bases (now recorded while the table is built), and an untyped relocation kind
that needed a defensive `default` (now the `CodeRelocationType` union, so the
switch is exhaustive). Rebutted: the legacy JS-host object route in
`compiler/output.ts` keeps its own front end; it is deleted with gc in #8057
slice 3b, not rewritten here (JS-host output stays unchanged). An independent
review is still owed before the hold is released.
