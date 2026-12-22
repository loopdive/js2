---
id: 8613
title: "The profiled program passes run on both backends"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: high
reasoning_effort: high
task_type: performance
area: backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8456, 8513]
related: [7682, 8417, 8428, 8430, 8446, 8461, 8479]
origin: "Two stacks of 2026-12-22: neutral object operations with linear memory (#8379), and the profiled passes for Acorn (#7682 to #8479), whose passes are to be compared on both backends"
# 2026-12-22: every edge below is one that 9afc01cf66 added on its own branch; the merge adds none.
import-cycles-allow:
  - backend->ir: 123 # 2026-12-22 (#8613): the merged stack compares prepared data with `ir/program/data.ts`
  - emit->wasm: 6 # 2026-12-22 (#8613): unchanged; it counts now that `src/wasm` writes binaries
  - ir->runtime: 22 # 2026-12-22 (#8613): the merged stack reads two contracts of the native realm catalogue
  - wasm->emit: 5 # 2026-12-22 (#8613): the readers of a finished binary (branch hints, hot calls, cold arms) use `WasmEncoder`
---

# #8613 — The profiled program passes run on both backends

## Problem

Two stacks grew apart. One rewrote the runtime and the program passes to neutral object operations and runs them for
linear memory too (#8417, #8446, #8456). The other added passes that read a profile, and more passes over receivers,
records and cursors (`codex/packed-growth-dec22`, 9afc01cf66). Those are written in GC instructions, so linear memory
cannot take them, and the two backends cannot be compared with the same passes.

## Implementation Plan

One merge of 9afc01cf66, no second runtime and no pass that knows its backend.

- **Conversion.** `scripts/neutralize-runtime.mjs` rewrites the GC instructions of every pass and runtime body the other
  stack changed or added. It gets a rule for `ref.test_null.eq`. By hand: comparisons where one neutral operation stands
  for two GC instructions (`object.as` with and without `nullable`, `object.null` with and without a type), because no
  type error shows them.
- **Neutral operations** (`src/wasm/model/neutral-instructions.ts`): `object.is` with `nullable`. `br_on_non_null` names
  no object layout and stays a plain branch. `src/backend/linear/` lowers both.
- **Order** (`src/compiler/prepared-lowering.ts`): passes, order of fields, lowering, then the cold regions. The last one
  names an arm by its place in the emitted body, so it runs on the lowered module of either backend.
- **Profiles.** What only asked for `backend === "wasmgc"` asks for the standalone target: the profile of inlining, the
  sites of truth tests and calls, the profile of branches. `src/wasm/code-immediates.ts` decodes the SIMD instructions
  linear memory uses, so the readers of a finished binary (hot calls, cold arms, branch hints) read both.

### Acceptance

- Acorn's corpus on both backends: 23/23 files and 2/2 API cases. Both modules hold functions whose names end in
  `__views`: an unknown writer of a property table turns the receiver layouts off without failing a test.
- The tests of the merged modules of both stacks pass. No program of `benchmarks/suites` is slower than before.
- Code quality: one pass pipeline and one runtime; no condition on the backend in a pass; the walkers of instructions
  serve neutral and GC bodies with one implementation.
