---
id: 9862
title: "Choose how a program gets js2's libraries: compiled with it, carried, or beside it"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: feature
area: tooling
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9366, 9482, 9580, 9595, 9828]
loc-budget-allow:
  - src/cli.ts
  - src/index.ts
  - src/compiler.ts
  - src/runtime.ts
  - src/ir-option/compile.ts
---

# Static or whole program, and never a shared file

A program is compiled together with js2's own libraries, or (development builds) carries a finished copy of them (#8635).
Which one happens follows from `-O0` and `--prefer quick-build`; nobody can choose. And each program carries its own copy:
ten programs on a page are ten times 2 to 5 MB, and Binaryen optimizes the library again for each.

Project lead, 2026-12-26: make it an option, whole program or not, static or dynamic linking; dynamic next.

## Implementation Plan

- `src/shared/contracts/library-link.ts`: the three values, and what a library beside a program is.
- `src/compiler/shared-library.ts` (new): the second way out for a program that `putOnLibrary` has placed. The library gets
  exports and the host's functions as imports: `appendModule` joins a module that holds only these to it. The program
  imports what it names of the library. Its code keeps the library's indices and is written with a `ModuleLayout` that maps
  them, so no pass over the code is needed. `emitOnLibrary` (static) keeps its bytes.
- `namedEntries` (`library-links.ts`) is the part of `reachedFunctions` that both ways need.
- The library's name holds the digest of the library before Binaryen. A program cannot start on another one, and can on
  the same one with other optimizer settings.
- One instance of the library for each program: built-in objects are not shared, the engine's compiled code is.
- The library asks its host for all it may need. The loader answers for what the program does not declare as the functions
  do that a program on a library has in that place (`fillSlots`).
- `src/runtime/library-link.ts` (new) loads the pair, for the API and for the generated helper.
- Binaryen optimizes program and library apart, and the library once: `optimizedLibrary` keeps it in the library store.

Acceptance criteria

- The three ways print the same. Two programs name the same library with the same bytes, and share no state.
- The bytes of whole programs and of static ones do not change.
- Quality: static and dynamic share all but the emission; no second walk over the code, no second loader.

## Result

2026-12-26, Node 24, 4 cores (other work ran beside it, so times scatter by a quarter), in-process builds with `optimize: 3`.
The library was compiled and optimized before; optimizing it takes 4 to 6 s once.

| build, run | whole program | static | dynamic |
|---|---|---|---|
| hono, 44 KB bundle | 69 s, 1.4 s | 45 to 56 s, 5.5 to 9.7 s | 28 to 32 s, 5.5 to 8.5 s |
| URLs | 37 s, 1.9 s | 15 s, 5.1 s | 6.7 s, 4.8 s |
| JSON | 7.6 s, 0.23 s | 10.6 s, 0.46 s | 5.7 s, 0.48 s |
| interpreter | 7.4 s, 0.85 s | 14.6 to 16.9 s, 2.3 to 2.8 s | 9.4 s, 3.0 s |

- Sizes with the optimizer: JSON 75 KB, URLs 130 KB, hono 849 KB, beside 2.25 MB (console) or 3.36 MB (web classes).
  Static has 1.4, 2.8 and 4.0 MB.
- The program is slower than a whole one because the middle end's passes need a closed module and Binaryen cannot copy
  library code into the program. So the default stays `whole-program`.
- An instance of the library takes 8 to 12 ms.
- The performance report no longer gives code offsets for a program on a library: they were those of other functions.
- Not done: the optimized library in the npm package; a source map for a program on a library; `crypto`, `Temporal` and
  `Intl`; WASI.

`tests/issue-9862-library-link.test.ts`.
