---
id: 9986
title: "The encoder takes a program's object operations as they are"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9921, 9977]
assignee: "ttraenkler/claude-wasm-columns"
---

# #9986 — The encoder takes a program's object operations as they are

Second part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

The final steps work on object operations (`record.get`). Before the encoder, each of them was turned into a GC
instruction (`struct.get`), which copies nearly every list of a program. The copies are new lists, so nothing that is
known of the old ones, such as their columns, reaches the encoder. The start ahead of time then rewrites the copies again.

## Implementation Plan

- `src/wasm/physical/neutral-to-gc.ts`: the conversion becomes a table, `GC_FORMS`: per object operation its GC operation
  and which field is which. It is cut into two steps. `encodableProgram` writes out scans and rare arms, which are other
  code in WasmGC. `gcProgram` replaces the operations by GC instructions, for who reads or renumbers those: the text
  form, and programs on a library, for WASI, with host services or with a separate RegExp engine.
- `src/emit/operands.ts` joins `GC_FORMS` with the table of operands, so an object operation is encoded as its GC form.
- The start ahead of time (`src/backend/wasmgc/startup`, `started-module.ts`, `finished-setups.ts`) reads object
  operations.
- Acceptance: same bytes, and the conversion and the start take less time. Quality: the GC form of an operation is written
  down once.

## Result

- Same bytes for Acorn and for the 805 programs of `scripts/prepared-byte-identity.mts`.
- Acorn, Node 24: the conversion takes 61 ms instead of 139 (mean of three and four builds), the start ahead of time 743
  instead of 826. The last encoding takes about 10 ms more, because `object.null`, `object.is` and `object.as` still
  become an instruction first. The whole build (28 s) is not measurably faster.
- Lists without a scan or a rare arm now reach the encoder as the final steps left them. That is what the next part needs:
  the encoder reads their columns.
- `src/backend/wasmgc/texts` (#8853) reads the programs in this form too.
- Six tests in files that this change touches failed on main, because main had moved on from what they expected: 7981,
  7983, 7993 and 8030 are repaired. Four files whose only test fails on main stay as they are: 8047,
  `prepared-bound-store-regions`, `prepared-nested-cursor` and `prepared-nested-receiver-fields`. They look for fast paths
  that main no longer takes. Whoever repairs them reads the module with `lastEmitted` (`tests/helpers/emitted-module.ts`).
- Programs with kernels (`completeModule`, `src/compiler/kernel-image.ts`) come after the lowering and add plain GC
  instructions to the module, so they get the module from `gcProgram`.
