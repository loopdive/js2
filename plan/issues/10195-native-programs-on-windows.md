---
id: 10195
title: "Native programs on Linux, macOS and Windows"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: codegen-linear
language_feature: none
goal: standalone-mode
related: [9357, 9511, 10170]
---

# #10195: Native programs on Linux, macOS and Windows

## Problem

`js2 app.js --native` refused Windows, and nothing tested it on macOS. Project lead, 2026-12-27: "support all three."

## Implementation Plan

The C runtime calls POSIX, which Windows does not have. A second copy of the system calls for Windows would have to be
kept equal by hand, so Windows gets the functions of POSIX that the runtime uses instead, and everything above them
stays one text.

- `src/native/system/`: what differs. `posix-c.ts` holds the includes, the memory ranges and the signals that were in
  `runtime-c.ts` and `wasi-c.ts`; `windows-c.ts` and the two files it joins the same for Windows, with a table of descriptors, files, folders,
  links, times, `poll` and arguments and environment in UTF-8. The preprocessor picks one.
- Faults: a vectored exception handler tells an access outside a memory, a full stack and a missing instruction apart.
- `src/native/clang.ts`: `madeFor` asks clang for its system. The linker's flags follow that, not the machine, so that
  another clang (MinGW, a cross compiler) works.
- Tail calls: `src/native/handed-arguments.ts`. LLVM cannot make a tail call on Windows with x64 whose callee needs more
  room for arguments than the caller got ("Can't handle guaranteed tail call under win64 yet"), and it passes a vector
  as an address in the caller's part of the stack. Windows has four registers for arguments. So the fifth argument
  and those behind it, and every vector, wait in variables: the caller stores them last, the function loads them first.
  Only functions between which tail calls change the signature do that for the fifth argument. Which parameters it
  concerns depends on the signature alone, so calls through tables agree. A function as a value takes two registers.
- `.github/workflows/native-programs.yml`: the tests of native programs on all three systems, on a pull request only
  where it changes `src/native` or `src/link`.
- Quality: no `#ifdef` between the lines of the shared runtime; LLVM's text for Linux and macOS stays byte for byte.

## What did not work

- `-exception-model=dwarf` and the target `windows-msvc` or `windows-gnu` make no difference to the limit of tail calls.

## Not covered

- On Windows `process.env` finds a name only as the system spells it.
- Timers wait while somebody types a line in the console, because Windows gives a line only whole.
- Renaming a folder over an empty one, or a file over a folder, is refused, as in Node on Windows. A path below a file
  answers ENOENT there, also as in Node.
- On Windows a program cannot take connections from a socket that it is started with, and WebGPU is refused by name.
- Windows on ARM is not tested. The program that runs test262 natively (`observed-program.ts`)
  stays on Linux and macOS.
- On ARM a function that calls itself and can never return runs forever instead of ending with "call stack exhausted":
  LLVM sees that it never returns and keeps no return address on the stack. One that could return ends as on x64.
