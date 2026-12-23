---
id: 8107
title: "Relocatable objects: relocate global inits, element segments, start, exports and table indices; make src/link read GC objects"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: m
feasibility: medium
task_type: feature
area: compiler
language_feature: compiler-internals
goal: architecture
parent: 8057
related: [8082]
---

# Relocatable objects: relocations outside the code section, and a linker that reads them

Follow-up of [#8082](8082-compile-to-object-standalone.md), filed from its
adversarial review (2026-12-17).

## Problem

`compileToObject` (standalone, `src/emit/object.ts`) relocates only the code
section: every function, global, tag and concrete type index in a body is a
5-byte padded LEB with a `reloc.CODE` entry. Everything else is a plain LEB
with no relocation, so a linker that renumbers a space must treat it as fixed:

- global initializers (`ref.func`, `global.get` in constant expressions);
- element segments (function index lists, offset expressions);
- the start section;
- export descriptors (resolved through `resolveLayout`, but not relocatable);
- the `call_indirect` table index (`R_WASM_TABLE_NUMBER_LEB`, no table symbols
  are emitted either).

The in-repo linker (`src/link`) cannot read these objects at all:
`parseObject` throws `Unsupported type form 0x50` on the first GC type
definition (a subtype/`sub` entry). This is the same for the gc target's
objects on main, so it predates #8082.

## Implementation Plan (to refine before code)

- Measure first: which of the sections above appear in standalone objects of
  the emit-identity corpus (`scripts/emit-identity-corpus/`).
- `src/emit/binary.ts`: route the constant-expression encoder (globals,
  element offsets) through the same `indexImmediate` seam used for bodies,
  recording section-relative offsets per section; add element-segment
  function lists and the `call_indirect` table index. `emitObject` writes one
  `reloc.<SECTION>` per relocated section (`reloc.ELEM`, `reloc.GLOBAL` as the
  LLVM convention allows) and table symbols for `R_WASM_TABLE_NUMBER_LEB`.
- `src/link/reader.ts`: parse GC type sections (`rec`, `sub`, `sub final`,
  struct/array) or reject GC objects with a clear diagnostic.
- Acceptance: an independent decoder (`tests/helpers/wasm-code-immediates.ts`
  extended to the other sections) finds no unrelocated function/global/table
  index in any section of a GC object; `emitBinary` bytes unchanged
  (`prove-emit-identity`); a two-object standalone link round-trips or fails
  with a stated reason.
