---
id: 10749
title: "`--evaluate-start` for commands: the first modules run while compiling"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9024, 9059, 9296, 10738]
layer-budget-allow-built-ins:
  count: 2
  reason: "2026-12-31: the time origin is asked for at the first read, so it needs a variable in a module of its own"
layer-budget-allow-output:
  count: 6
  reason: "2026-12-31: an image of 126 MB needs fewer data segments than engines take; the compiler layer lost 9 lines"
---

# #10749 — Commands that start ahead

## Problem

`--evaluate-start` (#10738) runs a program's top-level code while compiling. A WASI command and a `--native` program are
left out, because their code can ask for files, arguments and the time. So a real `tsc` still reads its library files at
each start, though the module that does so asks for nothing.

## Implementation Plan

- `src/compiler/start-in-parts.ts`: the start calls one function per module. It gets one part per call, which an export
  runs one at a time. The compiler runs parts until one asks the host, throws or draws a random number. That part leaves
  traces, so the parts before it run once more in a new instance, whose memory is the program's. The command goes on
  behind them, by the count that its memory holds.
- `started-module.ts`: `ModuleStart.entered` names the start to run where it is not the module's own.
- `trapping-services.ts`: the one place that makes functions trap that ask a host, for embedder and command.
- `scripts/typescript-compiler/command.mts` writes `tsc` as such a program: the compiler, its library files, and its
  system on Node's API.

Only on linear memory, which `--native` uses. On WasmGC a start makes its objects in a start function, which a command
cannot have.

Acceptance: a command prints and ends as before. A module that stops midway while compiling runs once. Without the option
no program changes. `tsc` gives the same output and files as in Node.

## Result

- A native program whose first module makes 300,000 objects: 123 to 159 ms per run in place of 365 to 415 ms (5 new
  processes each, Linux x64, clang -O3, 2026-12-31). Output, errors and exit codes are the same.
- `tsc` 5.9.3 compiles whole to a native program and gives the same output and files as in Node for two projects (2 and
  675 files, TypeScript's own library files among them). That build still read its library files at each start: Node's
  modules came first, and they ask for the time and the arguments. `main.js` now imports the compiler first.

## Open

- Node's own modules ask the host while they load, for the arguments and `performance.timeOrigin`. A module behind them
  does not run while compiling, so a program has to import its preparation first.
- `process.cwd()` is `/` in a native program, so `tsc` takes the directory from `PWD`.

### Programs that only name the clock

`performance.timeOrigin` asked the host for the date when its library loaded, in front of the program's own modules. TypeScript
names it for `--extendedDiagnostics`, so nothing of `tsc` ran ahead (12-31). It is an accessor now and asks at the first read.

### The passes were lost

The first version added a type to the program for the function that runs the next part. The passes find what they know about a
program by its list of types (`registerPropertyReadSlots` and others), so a command with `--evaluate-start` got none of them:
no wide or compact records, no fused reads. Now that function has the type of the start, and a global tells whether it ran a
part. A test looks for wide records in such a command.

### The library files were still read at each start

Two more things kept `tsc`'s library files out of the starting memory (12-31):

- A file whose text has the word `setTimeout` got Node's library in front of it, which asks for the arguments. TypeScript's
  library files declare that function, and its compiler has parameters of that name. Now only a file that reads a timer gets it.
- The memory after the start (201 MB, before 28) came in 170,358 data segments, and engines take 100,000. A large image is
  split only at longer runs of zeros now, so that it has at most 50,000.
