---
id: 9977
title: "The encoder knows the operands of each Wasm operation from a table"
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
related: [9375, 9921]
assignee: "ttraenkler/claude-wasm-columns"
---

# #9977 — The encoder knows the operands of each Wasm operation from a table

First part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

`encodeInstr` spelled out about 90 operations in a `switch`. Whoever wants to know what the numbers of an operation are
has to read that code. Two pieces of work need it as data: an encoder that reads rows of numbers instead of objects, and
the join of modules that were written in parts, which has to find every number that names a function, type, global or tag,
and to know whether it is signed.

## Implementation Plan

- `src/emit/operands.ts` (new): per operation its fields in the order of the bytes, each with the name of its kind
  (`function`, `type`, `heapType`, `plain` ...). A kind checks the number and writes it. A field that is missing from the
  table, or named wrongly, does not compile; the kind itself is not checked by a type.
- `src/emit/opcode-tables.ts` lists the opcode of every operation but the eight that hold nested code or a list of
  numbers, or end in a fixed byte; its type demands all of them.
- `src/emit/instr-encoding.ts` keeps those eight and the handling of shared lists.
- Acceptance: same bytes, same error messages, no slower. Quality: no operation is spelled out twice.

## Result

- Same bytes for Acorn, for the 805 programs of `scripts/prepared-byte-identity.mts`, and for all 296 names of operations
  with three sets of numbers each, written by the old and the new encoder.
- Time to write Acorn's module (1.7 MB), median of 17 in three processes in turn on Node 24: 88.9, 80.9, 87.1 ms before,
  89.5, 81.5, 81.3 ms after.
- A fresh review compared the first version with main in 1.3 million calls, with and without validation and relocations:
  no difference in bytes, relocations or errors. One order changed: after a failed validation the opcode may already be
  written; nobody uses the encoder after that. Its remarks on the table are worked in: kinds have names, data segments
  have a kind of their own, and a forgotten field does not compile.
