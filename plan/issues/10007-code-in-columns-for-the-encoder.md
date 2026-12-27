---
id: 10007
title: "A finished module keeps its code in columns, which the encoder and the stored texts work on"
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
related: [9375, 9963, 9977, 9986]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10007 — A finished module keeps its code in columns, which the encoder and the stored texts work on

Third part of issue 9963, which keeps Wasm code in columns of numbers up to the binary. It goes from the binary
backwards, so that no step in the middle converts columns to instruction objects and back.

## Problem

Between the final steps and the binary, the code of a program is copied about five times: object operations written out,
start ahead of time, setups removed, texts moved, encoding. For Acorn that is about 0.7 s of 25 s.

## Implementation Plan

- `src/emit/packed-code.ts`, new: `PackedCode`, a module's code as columns of 32-bit words. A row is an instruction:
  its place in `ENCODINGS`, and its two operands or both halves of the only one. An instruction with nested code, and one
  whose operands no row can hold, is kept as an object beside the columns. A list is a range of rows. A step that changes a
  list writes new rows behind the others and keeps the list's number, so what holds the list does not change.
- `src/emit/operands.ts`: the table of operations becomes a list, so that a row can name an operation by number.
- `src/emit/instr-encoding.ts` writes lists of rows. It no longer keeps a cache in a module variable.
- `src/backend/wasmgc/texts` finds and replaces rows.
- `FinishedModule` is what can be written: a module with instruction objects, or with columns. `unpacked` gives the
  objects to who reads them: the text form, programs on a library, for WASI or with host services.
- Acceptance: same bytes. Quality: one encoder for both forms, no second description of an instruction.

RESULT
