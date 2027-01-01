---
id: 9677
title: "js2 --cache keeps V8's machine code of a program"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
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

- `scripts/machine-code.cc`: a small addon with V8's public interface for it (`CompiledWasmModule::Serialize`,
  `WasmStreaming::SetCompiledModuleBytes`). `scripts/build-js2-executable.mjs` compiles it and puts it into the executable.
- `src/run/stored-machine-code.ts`: `withStoredMachineCode` loads a program with the stored code, or stores it after the first run.
  V8 itself refuses code of another version, of other flags or for another processor.
- `src/run/program-cache.ts`: the cache of `--cache`, one for the Wasm and the machine code, taken out of `stored-builds.ts`.
- `runProgram` takes its two replaceable steps, `build` and `load`, as one object.

Acceptance: the second run of a program starts faster and prints the same; code that V8 refuses does no harm.

## Result (2026-12-26, 4-core cloud container, Node 25.9)

Loading and running a stored program, median of seven runs in the executable of issue 9694:

| Program | without its machine code | with it | code |
| --- | ---: | ---: | ---: |
| texts | 47.7 ms | 36.6 ms | 27 KB |
| 500,000 object literals | 107.7 ms | 96.4 ms | 28 KB |
| closures | 18.1 ms | 17.8 ms | 4 KB |
| `console.log("hi")` | 3.6 ms | 4.0 ms | none |

So it saves about 10 ms where V8 optimizes much, and nothing in a small program. V8 checks its version, its flags and the
processor, but not the bytes: with 64 of them changed the process crashed. So `program-cache.ts` puts a checksum
before everything it keeps, and what is damaged is made again.
