---
id: 9963
title: "Keep Wasm code in columns from code generation to the binary"
status: in-progress
sprint: Backlog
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
  the two operand columns, about 800 are left. A closure's function and a called method's candidates are most of these.
- **`src/wasm/physical/code-writer.ts`** (new): writes rows. A nested list can be written before its owner and attached
  later; the position of rows since a mark can be set afterwards; the last operation of an open list can be asked; code
  that exists as objects can be appended.
- One row per list. A changed list gets new rows at the end, an unchanged one is shared, and no row is edited in place.
- Nothing in it names WebAssembly's encoding: a backend for another C-like core reads the same rows.
- While steps are converted one at a time, a list exists as objects only when somebody asks for it, and is kept then.

## Implementation Plan

Each step is a pull request of its own with the same bytes for Acorn and the 805 programs.

The order is from the binary backwards. Steps hand each other lists of objects, so a converted step in the middle would
need both forms before and behind it. From the back there is one place where objects become rows, and it moves towards
code generation with each step.

1. **Encoder.** Issue 9977 (PR 9757): a table says per operation what its numbers are (a function, type, global, tag, label
   or plain number, and whether it is signed). The same table later gives the list of places for joining modules.
2. **Encoder from rows, together with the conversion to GC instructions.** `encodeInstr` takes a list that is written down
   from its rows. The table gets entries for the neutral operations (`record.get` is written as `struct.get` with the same
   two numbers), so the conversion makes no objects; only `sequence.scan` and the rare arms still need new rows. The start
   ahead of time (`src/backend/wasmgc/startup`), which reads and renumbers the finished code between two runs of the
   encoder, reads the same rows. Code of the old compiler and of linear memory is written down as rows first.
   Tried on 2026-12-27 with Acorn's finished code (285,776 rows in the encoder's form): encoding the function bodies takes
   5 ms from rows and 46 ms from objects, but writing the rows down takes 48 ms. So an encoder from rows alone brings
   nothing; it pays once the conversion gives it rows that are there already.
3. **The writer, with `shareLocals`** as its first user, then the final steps from the last to the first:
   `replaceTailFrames`, `carryLocalReferenceFacts`, `carryRealmState`, `fuseBoundTypeTests`, `projectMethodSubtypes` and so
   on. Maps keyed by an instruction object (38 places) get keyed by row.
4. **The emitter** of `src/ir` writes through the writer. The thread of [PR 9698](https://github.com/loopdive/js2/pull/9698)
   does this step, last.

Tried on 2026-12-27: a version of `instruction-parts.ts` gave back all 847,489 instructions of Acorn exactly, with 795
parts. Reading everything of an instruction takes 110 to 160 ns, today's three numbers 50 to 60 ns. For all 2.67 million
rows that would cost 0.2 s, so the full read belongs at the one place where objects become rows (326,000 instructions,
about 0.05 s), not into today's `describe`.

Rejected: rows written by the emitter first. While the steps behind it need objects, both forms are made: 60 to 120 ms
slower in the trial of the source-to-IR piece (9930).

## Acceptance criteria

- No step between the emitter and the encoder makes an instruction object (counted for Acorn).
- Same bytes: Acorn and the 805 programs. Acorn's whole build is measured before and after each step.
- Quality: one storage and one writer; the walkers and rewriters for objects that nobody uses any more are deleted in the
  step that converts their last user.
