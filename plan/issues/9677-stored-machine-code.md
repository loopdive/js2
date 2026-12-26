---
id: 9677
title: "js2 --cache keeps V8's machine code of a program"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
depends_on: [9649]
related: [9633]
---

# #9677 `js2 --cache` keeps V8's machine code of a program

## Problem

With `--cache` (#9649) a program that did not change is not compiled to Wasm again, but V8 makes its machine code again at every
start. Chrome keeps that code by itself for modules it streams (#9633). Node has no function for it: `v8.serialize` of a module gives an
empty shell.

## Implementation Plan

- `src/run/machine-code.cc`: a small addon with V8's public interface for it (`CompiledWasmModule::Serialize`,
  `WasmStreaming::SetCompiledModuleBytes`). `scripts/build-js2-executable.mjs` compiles it and puts it into the executable.
- `src/run/stored-machine-code.ts`: `withStoredMachineCode` loads a program with the stored code, or stores it after the first run.
  V8 itself refuses code of another version, of other flags or for another processor.
- `src/run/program-cache.ts`: the cache of `--cache`, one for the Wasm and the machine code, taken out of `stored-builds.ts`.
- `runProgram` takes its two replaceable steps, `build` and `load`, as one object.

Acceptance: the second run of a program starts faster and prints the same; code that V8 refuses does no harm.
