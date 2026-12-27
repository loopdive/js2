---
id: 9263
title: "Development builds link one compiled console library from a disk cache"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 8759, 9188, 9206, 9234, 9227]
---

# Programs that print objects compile the console library again and again

A program that prints an object is compiled twice on the IR path: once to see that the realm's console is not enough, and once with
the console library's text (#7172). Issue 8635 can compile a library on its own and put a program on it, and nothing but tests and
the test262 runner uses that. This gives it a first use in ordinary builds, with a place on disk.

## Implementation Plan

| Part | Where |
|---|---|
| One answer per question on disk, in a directory per compiler: taken out of the function store (#9188) and used by both | `src/cli-cache-directory.ts` |
| `compiledLibrary(text)`: the compiled library of a Module's text, from the store or compiled now | `src/ir-option/compiled-library-store.ts` |
| The program on the console library, or as ever where it does not fit | `src/ir-option/on-stored-image.ts` |
| The console library with every part, one for all programs | `WHOLE_CONSOLE` in `src/compiler/console-library.ts` |

**When.** `--ir -O0 --cache-dir <dir>`, and no other build: the module carries the whole library and runtime (about 3 MB), and has no
text form. An optimizing build keeps linking from stored functions (#9188), before the whole-program passes.

**What does not fit** is compiled as without a cache, after the attempt, and a warning says why:

- a program that names `Date`, a timer or another global of the host: it needs another library or the host's clock, which
  a finished module has no connection to (since [9482](9482-library-image-for-quick-builds.md)). It gets no attempt and no
  warning, as does a program for WASI or with a page;
- a function with more than 16 parameters, which changes a function of the runtime;
- a direct call of `parseInt`, `isNaN` or `isFinite` in the program, for the reason below. That is a common one. Issue 9186 is
  about it, and until it is solved such a program gains nothing.

**`parseInt` in the library.** The library writes keys it computes, so a direct call of `parseInt` made the compiler keep the function
off the global object, where programs expect it (part of #9186). `format.ts` now reads it off `globalThis`, which needs #9206.

`compiledLibrary` is what Node's modules (#9227) can use for their texts.

## Result

2026-12-25, Node 22, 4 cores, a program of three statements that prints objects, whole command through `tsx`:

| Build | Time | File |
|---|---|---|
| `--ir -O0` | 13.6 to 16.4 s | 80 KB |
| the same with `--cache-dir`, first time | 65 s | 3 MB |
| the same, later | 8.7 to 9.6 s | 3 MB |

A review ran about 25 programs with and without the library: all that compile on both print the same, also those that change
built-ins.

## Acceptance criteria

- [x] Programs on the library print what node prints (`tests/issue-9263-compiled-console.test.ts`)
- [x] What does not fit is compiled as before; the command line without `--cache-dir` never asks for a library
- [x] A damaged file is compiled again
- [x] Code quality: one cache directory for functions and libraries, no second way to compile a library
