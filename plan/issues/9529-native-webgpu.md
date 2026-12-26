---
id: 9529
title: "Native programs calculate on the graphics processor through navigator.gpu"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
task_type: feature
area: codegen-linear
goal: standalone-mode
related: [9357, 9287, 9298, 9379]
loc-budget-allow:
  # 2026-12-25: one documented field of the public CompileOptions, which can only stand there.
  - src/index.ts
---

# #9529: Native programs calculate on the graphics processor through navigator.gpu

## Problem

The project lead asked for native programs to use the graphics processor. A program made with `js2 app.js --native`
(#9357) has no way to reach it.

## Decision

The program says what runs there, through the standard API `navigator.gpu` and shaders in WGSL. The compiler moves nothing
by itself: WGSL has no 64 bit floating-point numbers, so a loop that moved would give other results than JavaScript.
See [ADR-0024](../../docs/adr/0024-native-programs-through-llvm.md).

## Implementation Plan

- **Contract** (`src/shared/contracts/webgpu-abi.ts`): the operations, limits and features, one list for both sides. The
  one host call is a row of the existing table of system calls (`system-calls.ts`), which gets a module name.
- **Library** (`src/stdlib/webgpu/`): the API in TypeScript, one file per concern (requests, values, errors, buffers,
  pipelines, commands, device). It passes words and bytes through the shared memory of `src/stdlib/system/memory.ts`.
- **Finding and joining** (`src/ir-option/webgpu-program.ts`): next to `system-program.ts`, whose name tests it reuses.
- **Host in C** (`src/native/webgpu-c.ts`): reads the requests and calls `webgpu.h`.
- **Building** (`build-executable.ts`, `src/cli.ts`): `--native-webgpu <dir>`; both options of native programs that take a
  value are read in one place.

Acceptance:

- A program with several bind groups, dynamic offsets, indirect dispatch, copies, mapping and error scopes gives the
  results that the specification says.
- What is missing is an error with a name: parts for drawing, other members of `navigator`, the missing option.
- Without the option nothing changes, except the error below.
- Code quality: one list of operations, no second way through the shared memory.

## Result

- `tests/issue-9529-native-webgpu.test.ts`. The part that needs a graphics processor runs where `JS2_WGPU_NATIVE` names a
  release of wgpu-native. It passed on Linux x86-64 with wgpu 29.0.3 and Mesa's software driver; no real graphics
  processor was at hand, and CI has none either.
- 16 MB go to the graphics library in 60 ms and back in 59 ms. Copying through an array that the library makes itself was
  what made writing fast (420 ms before): reads of an array of unproven origin are slow.
- A fresh review found writes that a later `mapAsync` did not see, because wgpu keeps them until the next submit, and
  mistakes at which wgpu ends the program (submitting commands that use a destroyed or mapped buffer, or after an error).
  The library now finds these itself and reports them. All operands exist before the first one is written, so a getter of
  the program can use WebGPU too.
- A command that names a global of a web page, such as `document`, compiled since #9298 into a program that failed with
  "Uncaught exception". Now the compiler says that a command does not have it.

Limits, in `docs/cli.md`: calculations only, and waiting for the graphics processor stops the whole program.
