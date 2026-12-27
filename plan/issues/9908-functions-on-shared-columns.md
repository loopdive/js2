---
id: 9908
title: "The columns of a function are views on shared memory, and passes can add instructions to them"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9853, 9868]
assignee: "ttraenkler/claude-shared-columns"
---

# #9908 — The columns of a function are views on shared memory

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9868](9868-one-reading-per-function.md). It is the
foundation for the other steps between source and Wasm that are to work on columns: translation, narrowing, boxed
numbers, slots, inlining, the output.

## Problem

- Each column of each function is an `Int32Array` of its own, blocks are objects. Neither threads nor a core in
  another language can read that.
- A pass can change, replace and drop instructions, but not add one. Most of the passes that are left do.

## Implementation Plan

- `src/shared/contracts/word-memory.ts` hands out room for columns of 32-bit words. Each starts at a multiple of 16
  bytes. It is the only module that knows what kind of memory it is. In the shared layer, because the passes on Wasm code need it too.
- `PackedFunction`: columns for instructions (with `alloc` now), operands, buffers, blocks and targets. Every number counts
  from the start of the function. A full column moves. Terminators stay objects beside the columns, as the sources of the
  instructions do, until translation and output work on columns.
- What a pass needs to add instructions: `newValue`, `addInstruction`, `addOperand`, `addBuffers`, `copyInstruction`,
  `readInstruction` (from an object), `BufferWriter` (links a buffer) and `rewriteInstructions` (the counterpart of
  `rewriteBlocks`). The reader itself is written with them.
- First user: `repeat-comparisons.ts`, which adds a copy of a comparison in front of each branch.
- `unpack-function.ts` holds the way back to objects, apart from the columns.

Quality: one way to link a buffer, one to walk all instructions, one count of uses (there were two). No pass knows how a
column gets its room.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn.
- The optimizer is not slower.

## Result

- 805 programs, with the self-checks on: 0 differ from the reference. Acorn: the same module (sha256 `efe0120408b7…`).
- Profile of the second Acorn build in a process, 2026-12-27, before (dc3582f42) and after: optimizer 3.23 s and 3.25 s,
  dead code 26 ms and 20 ms, reading functions 0.55 s and 0.57 s, whole build 21.6 s and 21.0 s, which scatters by more
  than that. This step makes nothing faster by itself.
- A loop over 460,000 linked instructions takes 2.4 ms on separate arrays and 2.3 to 2.4 ms on shared memory.
- Reading asks 697,000 times for the number of an instruction, 169,000 of them new ones. That is most of its time, and it
  goes away only where nobody makes objects between two steps.
