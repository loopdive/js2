---
id: 10767
title: "Native development builds take the runtime from an object that is built once"
status: done
completed: 2026-12-31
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
related: [8635, 9862, 10012, 10137, 10145, 10160, 10183, 10774, 10781, 10785]
layer-budget-allow-output:
  count: 194
  reason: "2026-12-31: programs are linked with an object of the library, a kind of build that did not exist"
---

# #10767: Native development builds take the runtime from an object that is built once

## Problem

`js2 --native -O0 --cache-dir` takes 10 to 12 s for a program that prints one object. Nearly all of that is js2's runtime,
which is the same in every program: js2 compiles it, lowers it to linear memory, translates it to LLVM and gives it to clang
each time.

## Measurements before

2026-12-31, a cloud box with four cores, clang 18, Node 25.9, main 8d4994b2c1. js2's time for a program of four lines
(warm, `compile` in one process):

| build | ms |
| --- | --- |
| WasmGC on the library, which is not touched again | 3,400 |
| linear memory on the library | 11,400 |
| linear memory without the library, `quick-build` | 5,400 |

So an object of the library alone makes no build shorter: js2 must not go through the library's functions either. A trial
found all 6,309 lowered functions of the library and all answers of the analyses the same for six different programs. So
one program can leave them for all others.

## Implementation Plan

1. **Commands on the library.** `imageFor` picks one library for all of them; the store has it with `isForCommands` and
   `besideLinear`, and `lowerOnBodies` makes the command.
2. **The library lowered once** (`compiler/linker-library.ts`). The first program keeps all functions of the library. Its
   module is what the linker takes them from, and beside it the store gets what `KeptLibrary` compares and one record of
   facts for each function (`backend/linear/stored-facts.ts`; `code-facts.ts` asks code or record in one way). In a later
   program a library function has no code. It lowers itself only the 123 functions that ask for a helper of the backend
   first and the 19 dispatchers that a tail call copies. With other answers than the first one it is compiled whole.
3. **The library's object** (`native/linked-library.ts`). clang builds the functions of that module as weak ones, once for
   each compiler and processor. Later programs define only those that they have in another form (`shared-functions.ts`, as
   #10145 does for test programs). Names of globals come from their numbers, as their first user may be left out, and every
   function may throw and takes the convention of tail calls, as the code that would tell is not there.
4. **Recursion.** The library's functions count no stack, so a program counts it where it calls them
   (`count-stack-depth.ts`), and gets 120 MB of stack (`DEEP_STACK_C`), as clang's frames are large without the optimizer.

First for development builds on Linux: without optimization the program's own passes do not matter.

Quality: the linear backend has one way to ask about a function. No second lowering, and no flag that tells a program on a
library from another one below `prepared-lowering.ts`.

### Acceptance criteria

- Small programs are built faster than on main after the first build, and print what Node prints.
- Programs that are on no library keep their bytes.

## Result

2027-01-01, on the same box with main as merged into this branch: `js2 --native -O0 --cache-dir`, seconds for the whole
command run through `tsx`, two new versions of each program, one after the other:

| program | main | on the object |
| --- | --- | --- |
| prints an object | 10.6, 9.7 | 6.9, 6.0 |
| a class and a `Map` | 9.9, 8.7 | 8.4, 7.8 |
| `async` with a timer | 13.0, 12.3 | 8.6, 8.8 |
| `URL`, JSON and `sort` | 24.0, 19.5 | 9.6, 8.8 |
| `process.argv` and `process.env` | 13.2, 11.6 | 12.1, 9.5 |
| the first build of all | 11.9 | 64.7 |

Their output is the same. Programs that are on no library are byte for byte those of main (three programs, five targets).

- The first build after an update of js2 takes about a minute, as it makes the library. The package ships the compiled
  library (`web-command`), so there it is only the lowering and the object.
- Recursion through callbacks of the library goes deeper than before (`map` 2,194 levels, 857 on main). A recursion that
  stays inside the library and needs more than 120 MB, such as a call of 200,000 nested `bind`s, ends the program.
- The rest of the time: js2's start 1.1 s, its front half 2.8 s, the lowering 1.7 s, clang and the linker 0.7 s.

What is left for optimized builds, each with a gain measured in the prototype: object flow and the closed passes for the
program's functions with the library's facts, small runtime functions offered to clang for inlining, and tail forms that the
library brings. Without them some kernels take up to 33 times as long as today, with them 1.0 to 1.4 times.
