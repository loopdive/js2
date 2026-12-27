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

- `src/wasm/physical/packed-code.ts`, new: `PackedCode`, a module's code as columns of 32-bit words. A row is an instruction:
  the number of its operation, and its two operands or both halves of the only one. An instruction with nested code, and one
  whose operands no row can hold, is kept as an object beside the columns. A list is a range of rows. A step that changes a
  list writes new rows behind the others and keeps the list's number, so what holds the list does not change.
- `src/wasm/model/instruction-operands.ts`, new: the table of operands of issue 9977 moves here from `src/emit`, because
  the columns need it too. `src/emit/operands.ts` keeps how each kind of operand is written.
- `src/wasm/physical/operation-numbers.ts`, new: `code-columns.ts` (#9923) and `PackedCode` share the numbers of
  operations, and through `withRoomFor` how columns grow. They stay two stores: `code-columns.ts` only describes object
  operations that stay instruction objects, for the passes before. `PackedCode` is the code itself and takes over those
  passes from the last to the first.
- `src/emit/instr-encoding.ts` writes lists of rows. It no longer keeps a cache in a module variable.
- `src/backend/wasmgc/texts` finds and replaces rows.
- `FinishedModule` is what can be written: a module with instruction objects, or with columns. `unpacked` gives the
  objects to who reads them: the text form, programs on a library, for WASI or with host services.
- Acceptance: same bytes. Quality: one encoder for both forms, `src/emit` stays above `src/wasm` and `src/backend`, no second description of an instruction.

## Result

- Same bytes as main for Acorn and for the 805 programs of `scripts/prepared-byte-identity.mts`.
- Acorn, Node 24, mean of four builds in turn on 2026-12-27, against the branch before (issue 9986): moving the texts,
  which now includes writing the columns, and the encoding take 153 ms together instead of 197. The whole build (24 s) is
  not measurably faster. The larger gain is in the start ahead of time, which is next.
- Source maps gain entries: code that takes the place of an instruction now has the position of that instruction. Before,
  the read of a moved text belonged to the instruction in front of it.
- `encodeInstr` on hand-made code reaches the stack limit at about 1,300 nested blocks instead of 1,770. Programs reach
  other limits long before (between 200 and 400 nested statements), as they did.
- Tests that take the module from a spied `emitBinary` read it with `lastEmitted`. In three of these files, other tests
  failed on main and are repaired: 8002 (the conversion of a function to a primitive value asks for the layout, too), 8003
  and `prepared-array-push` (both expected a trap where the program now does what Node does).
