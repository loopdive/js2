---
id: 10862
title: "Optimized native programs can take the runtime from objects that are built once"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 9038
related: [9375, 10145, 10767, 10806]
layer-budget-allow-output:
  count: 86
  reason: "2027-01-01: optimized programs on a library are a kind of build that did not exist; the separate path of #10767 for the library's object is gone"
---

# #10862: Optimized native programs can take the runtime from objects that are built once

## Problem

Since #10767 a development build (`--native -O0 --cache-dir`) is linked with the compiled library. An optimized build still
compiles js2's whole runtime with every program: 13.3 s for a program that prints one object.

## Implementation Plan

1. **On request.** `--native --library-link static --cache-dir` links the library on Linux. Without the option nothing
   changes, because programs run slower on the library (below).
2. **The library in parts** (`native/linked-library.ts`). It goes through the same `commandSources` and object store as a
   program, so clang builds its parts in parallel and the store keeps them. This replaces the one large object of #10767
   and its own path through clang. A `Division` says which functions each side defines, with which linkage, and which
   it may copy.
3. **Short functions of the library** are given to clang beside the program (`available_externally`), so that it can
   inline them.
4. **What can throw.** The translation learns from the library which of its functions can, instead of a check after each call.
5. **A first program of js2's own** makes the library's module. Before, it was the user's first one, whose functions then
   came from the library's object, out of reach of the optimizer.
6. wasm-opt does not run on a program without its library's functions: they end in `unreachable` there, which it would
   believe and optimize their callers for.

Target structure: one path to clang for programs and libraries, in `build-executable.ts`'s `executable()`; `prepare()` loses its
library case. Quality criterion: no second partition, cache or clang call for libraries.

## Results

2027-01-01, a cloud box with four cores, clang 18, Node 25.9, main of that day with #10806. One build each, in seconds, and
the best run in milliseconds. "After an edit" changes one name; the caches have the program's other parts.

| program | new: whole | new: library | after an edit: whole | after an edit: library | run: whole | run: library |
| --- | --- | --- | --- | --- | --- | --- |
| prints one object | 13.3 | 6.0 to 8.0 | 13.1 | 7.7 | | |
| richards | 14.5 | 14.8 | 8.2 | 7.3 | 0.059 | 0.073 |
| deltablue | 15.8 | 21.6 | 9.6 | 14.8 | 0.160 | 0.208 |
| raytrace | 16.8 | 21.7 | 9.9 | 15.1 | 0.312 | 0.540 |

So the option pays for small programs that print objects, and not for larger ones. The first build of all takes 96 s. 60
programs of the tests and of our own print what Node prints.

Repaired on the way: `--native -O0 --package-link static` left out the library without the linker adding it, when packages
could not be linked. And a clang that is found under another name than `clang` or `CC` keeps its objects too.

## What is left

- clang still gets 5 MB of LLVM text for deltablue. Half are copied short functions: fewer of them (up to 2 KB, or only
  direct callees) saved no time. The rest are the program's own forms of large shared algorithms (`__construct_list`,
  `__object_set`): they know more cases than the library's, so they are not the same functions. Making them differ less would
  shorten builds of larger programs.
- Another 46 functions, 0.9 MB, differ from the library's only in the numbers of globals and addresses of constants, which
  move with the program's own.
- raytrace: why it loses more than the others.
- The option can become the default once programs run at most 5 % slower.
