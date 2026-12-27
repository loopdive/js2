---
id: 9963
title: "Keep Wasm code in columns from code generation to the binary"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
depends_on: [9923, 9960]
related: [9375, 9908, 9921, 9923, 9960]
assignee: "ttraenkler/claude-wasm-columns"
---

# #9963 — Keep Wasm code in columns from code generation to the binary

## Problem

Code generation builds a tree of instruction objects. The final steps write it down as rows of numbers to search it
([9923](9923-final-steps-search-wasm-code-in-columns.md)), but every change makes objects again, and the conversion to GC
instructions and the encoder read objects. Handing Acorn's finished code to another thread as objects takes 0.41 s, while
the encoder needs 0.13 s for it. So no stage between code generation and the bytes can run on several threads.

## What it can bring

Acorn, profile of 2026-12-27, 30 s in the profiler: final steps 4.7 s, writing lists into columns 0.55, searches 0.61,
making the code 0.72, conversion to GC instructions 0.13, encoder 0.37. On one thread the whole conversion can save
about 1.2 s (4 %, an estimate from this profile). The larger gain needs threads for the 4.7 s, and this is their
precondition.

## Target structure

- **`src/wasm/physical/code-columns.ts`** stays the storage and becomes complete: a row says everything about its
  instruction. Operation, two operands, nested lists (first, count), the number of its fixed part, and the source position
  in a column of its own.
- **`src/wasm/physical/instruction-parts.ts`** (new): the table of fixed parts, for what does not fit two numbers (a block
  type, catch clauses, marks of the optimizer). One narrow interface: part to number, number to part.
  Columns can take its place later. Numbers of functions, types, globals and tags stay out of it where possible, since
  they change between builds; the encoder has to find each of them, and whether it is signed.
  Measured for Acorn (2026-12-27): 847,618 instructions have about 2,660 different fixed parts. With the 64-bit constants in
  the two operand columns, about 680 are left. A closure's function and a called method's candidates are most of these.
- **`src/wasm/physical/code-writer.ts`** (new): writes rows. A nested list can be written before its owner and attached
  later; the position of rows since a mark can be set afterwards; the last operation of an open list can be asked; code
  that exists as objects can be appended.
- One row per list. A changed list gets new rows at the end, an unchanged one is shared, and no row is edited in place.
- Nothing in it names WebAssembly's encoding: a backend for another C-like core reads the same rows.
- While steps are converted one at a time, a list exists as objects only when somebody asks for it, and is kept then.

## Implementation Plan

Each step is a pull request of its own with the same bytes for Acorn and the 805 programs.

1. Complete rows, with a check (`JS2WASM_VALIDATE_PREPARED=1`) that each row gives back its instruction. Its cost counts
   against the change: writing a row must not get slower than today.
2. The conversion to GC instructions and the encoder read rows. Removes the objects of `gcProgram`.
3. The writer, with the final steps that cost most first: `local-reference-facts`, `retype-module`, `realm-state`,
   `cold-branches`, `number-regions`.
4. The other steps that write code. Maps keyed by an instruction object (38 places) get keyed by row.
5. The emitter of `src/ir` writes through the writer. The thread of [9921](https://github.com/loopdive/js2/pull/9698) does
   this step, last.

Rejected: rows written by the emitter first. While the steps behind it need objects, both forms are made: 60 to 120 ms
slower in the trial of the source-to-IR piece (9930).

## Acceptance criteria

- No step between the emitter and the encoder makes an instruction object (counted for Acorn).
- Same bytes: Acorn and the 805 programs. Acorn's whole build is measured before and after each step.
- Quality: one storage and one writer; the walkers and rewriters for objects that nobody uses any more are deleted in the
  step that converts their last user.
