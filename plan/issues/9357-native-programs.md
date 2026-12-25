---
id: 9357
title: "js2 app.js --native: a program for this machine"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: codegen-linear
goal: standalone-mode
related: [4544, 9157, 9287, 9056]
---

# #9357: js2 app.js --native: a program for this machine

## Problem

A program compiled with js2 needs an engine for WebAssembly to run. #4544 measured that a linear module can become a small
native program, but there is no command that makes one, and its speed was not measured.

## Implementation Plan

The finished module is the input, so that the meaning stays that of the linear backend ([ADR-0024](../../docs/adr/0024-native-programs-through-llvm.md)).

- **Reading** (`decode-module.ts`, `code-reader.ts`, `immediates.ts`): on the byte reader and the instruction table of
  `src/link`, which gets `immediatesOf` so that both walk over code by the same table.
- **Meaning of the instructions** (`numeric-operations.ts`, `vector-operations.ts`): one row each. What LLVM has no
  instruction for is a function in `llvm-library.ts`, which a module gets only when it names it.
- **Functions and module** (`function-to-llvm.ts`, `throwing-functions.ts`, `module-to-llvm.ts`): operands become values, and
  only calls that an exception can leave are tested.
- **Runtime in C** (`runtime-c.ts`, `wasi-c.ts`): the same text for every program.
- **Building** (`build-executable.ts`): finds clang and writes the program finished or not at all.
- **Command line** (`src/cli.ts`): `--native`, loaded only when it is asked for.

Acceptance:

- Every number and vector instruction gives the bits that V8 gives; control flow, memories, exceptions, tail calls, traps and
  system calls behave as WebAssembly says.
- Isolated files keep a memory each.
- What native programs lack is an error with a name, never another behaviour.
- Code quality: one table per kind of instruction, no second decoder of instruction operands.

## Result

- The tests compare 5 numeric types, 250 instructions and their edge cases with V8.
- 14 programs of the speed comparison give Node's results, in 0.70 of the time that V8 needs for the same module. Acorn
  parses itself in 61 ms instead of 95 ms. Programs that print have about 1.7 MB, those that only calculate 70 to 320 KB.
- Measured and left out: exceptions through registers or tables (at most 5 %), a fixed address for the memory (1 %),
  more inlining (1 to 3 % for a fifth more size).

Limits, in `docs/cli.md`: Linux and macOS (tested on Linux x86-64), clang 15 or newer, the limits of the IR path on linear
memory. A stack overflow ends the program instead of throwing a `RangeError`, and output that was not written yet is lost.
