---
id: 10767
title: "Native programs on a runtime that is compiled once"
status: in-progress
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 9038
related: [8635, 9862, 10012, 10137, 10145, 10160, 10183]
layer-budget-allow-output:
  count: 110
  reason: "2026-12-31: the stored lowered library, a form of the library that did not exist; to be reduced before the PR"
---

# #10767: Native programs on a runtime that is compiled once

## Problem

A native program that prints one object is built in 21 s, 11 s of them in clang. Nearly all of that is js2's runtime, which is the same in every program: js2 compiles it, lowers it to linear memory, translates it to LLVM and gives it to
clang each time.

## Measurements

2026-12-31, a cloud box with four cores, clang 18, Node 25.9, main 127e9df588 for the prototype and 8d4994b2c1 for the rest.

A prototype put a program on the compiled library and linked it with an object of the library's functions that clang had
built once (70 s):

- clang takes 1.2 to 2.7 s for what is the program's own.
- With the passes over the whole program and small runtime functions offered to clang (up to 2 KB of text), numbers, a
  sieve, arrays, texts and matrices are as fast as today, JSON takes 1.1 times as long, Maps 1.2, literals and classes 1.4.
  On the library as it is now, some take 33 times as long.
- js2 itself still takes 12.5 s, because every step before clang goes through the library's functions again.

Where js2's time goes for a program of four lines (warm, `compile` in one process):

| build | ms |
| --- | --- |
| WasmGC on the library, which is not touched again | 3,400 |
| linear memory on the library | 11,400 |
| linear memory without the library, `quick-build` | 5,400 |
| linear memory without the library, all passes | 8,400 |

So the library's object alone makes no build shorter. The 8 s between the first two rows have to go too.

`wasm-opt` before clang stays: with the native one that js2 ships it takes 1 to 2 s and saves clang more than that
(21.5 s against 22.8 s without it; Splay 7.3 against 7.9 s, navier-stokes 9.9 against 10.5 s, one run each).

## Implementation Plan

1. **Commands on the library** (this branch). `lowerOnBodies` makes a WASI command; `imageFor` picks one library for all of
   them; the store has it with `isForCommands` and `besideLinear`. A function that no code reaches loses its name, so that
   it does not count as one that asks the host. Alone this is slower (15 s against 12 s for a development build), so it
   lands together with 2.
2. **The library lowered once, in its file.** A trial on 2026-12-31 kept the lowered functions of one program for the next
   (#10183) with no library function left out: for six programs (an object, a class with a `Map`, a loop, `URL` with
   `JSON.parse` and `sort`, `async` with a timer) all 6,309 functions of the library and all answers of the analyses were the
   same. A program then takes 3.2 s instead of 6.9 s (warm, `quick-build`). So the lowered library can be a finished module
   for linear memory, as it is for WasmGC: its host calls behind slots (`COMMAND_SLOTS`), a program's own functions appended
   (`appendModule`). Beside it the file has one record of facts for each function, for the analyses of `src/backend/linear/`
   (`CallGraph`, `LoopFields`, `tidyFunctions`, `memoryAtEnds`, `keepsObjects`, `AllocatingCode`), and the answers that
   `KeptLibrary` compares. A program with other answers is compiled without the library. The functions of the backend that all
   code shares (123 library functions ask for them first) become part of the library.
   Trial (2026-12-31, `stored-linear-prototype.patch` in the project files), with #10774 and #10781:
   - **In the file:** the answers that `KeptLibrary` compares, what each function adds to the module (types, globals), and
     for each function its `CodeFacts` (0.8 MB) or its code (4.7 MB): the code of the 123 functions that ask for a helper of
     the backend first, and of the 19 dispatchers that a tail call copies (`replaceTailFrames`). Handles become places.
   - **Using it:** each other function gets a body of its own that is never read, for which `factsOf` is told the stored
     facts. The program lowers the 123 again, only to ask for the same helpers in the same order. The six tail forms that
     the library brings lie behind the program's functions, as `replaceTailFrames` would place them.
   - `cleanEntries` has to run where the library has tail forms, and reset the state that the library's code writes: the
     stored facts tell which.
   - **Figures:** six programs take 2.4 to 3.5 s, not 6.9 s (warm, `quick-build`), of which the linear backend takes 0.5 to
     0.6 s. All answers agree. Of 7,300 functions 5,588 are left out, and all others but five equal those of a whole
     build: the entries of the exports, whose reset is the open point above.
   - **What it replaces:** `isSameSource` and the packed code of `KeptLibrary`: a library that is lowered once needs
     neither.
   - With other answers, the program gets the bodies as today.
   The library's code itself goes to the linker, not to the program: see step 3. So no Wasm module is appended.
3. **The library's object.** One program with all functions of the library is translated once. `shared-functions.ts` makes an
   object of it with weak functions, one for each compiler, processor and optimization level. Later programs declare the
   functions that they left out and define the rest, among them the functions that ask the host and the helpers of the
   backend, which replace those of the object. `analyzeFunctions` (which functions throw, which change by tail calls)
   needs stored facts for the functions left out, too.
   Trial (2026-12-31, `native-object-prototype.patch`, `hit.mjs` and `native.mjs` in the project files), clang 18, 4 cores:
   - Seven programs print the right text as native programs. The object takes 20 s once (-O3, four parts). Each program then
     takes 0.3 s to translate, 1.3 to 4.7 s in clang (-O3; 0.6 to 3.9 s with -O1, 0.1 to 0.5 s with -O0) and 0.1 s to link.
   - The object has all functions as weak ones. A program defines only those whose text differs, which it lowers itself.
   - Names of globals that the library's code uses come from their numbers, not from their first user, since that may be left
     out. Which functions throw and which signatures change by tail calls comes from the object's module.
   - What is left for clang are mostly the program's own versions of functions of the runtime: with a class it gets another
     `__construct_list` (0.9 MB of text) and `__object_set` (0.6 MB) besides those of the library.
   - First use: development builds (`-O0`) with `--cache`, which already take stored libraries. The default needs step 4.
4. **The program's own passes on a library.** Object flow and the closed passes for the program's functions, with the
   library's facts from its file: only for a library that leaves the built-ins as they are (#10137). The library is built with
   the same passes.
5. **Default for `--native`**, once Octane and the kernels are within 5 % of today.

Quality: the linear backend has one way to ask about a function, whether its body or its stored facts answer. No second
lowering, and no flag that tells a program on a library from another one below `prepared-lowering.ts`.

### Acceptance criteria

- The program of four lines is built in less than 8 s with all optimizations.
- Programs that are on no library keep their bytes.
- Octane and the nine kernels within 5 % of a build without the library before it becomes the default.
