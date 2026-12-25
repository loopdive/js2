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
| The program on the console library, or undefined where it does not fit | `src/ir-option/on-compiled-console.ts` |
| The console library with every part, one for all programs | `WHOLE_CONSOLE` in `src/compiler/console-library.ts` |

**When.** `--ir -O0 --cache-dir <dir>`, and no other build: the module carries the whole library and runtime (about 3 MB), and has no
text form. An optimizing build keeps linking from stored functions (#9188), before the whole-program passes.

**What does not fit** is compiled as without a cache: a program that also needs the timer library, because a program can be on one
library, and one whose runtime differs from the library's (a call with more than 16 arguments).

**`parseInt` in the library.** The library writes keys it computes, so a direct call of `parseInt` made the compiler keep the function
off the global object, where programs expect it (part of #9186). `format.ts` now reads it off `globalThis`, which needs #9206.

`compiledLibrary` is what Node's modules (#9227) can use for their texts.

## Result

2026-12-25, Node 22, 4 cores, a program of three statements that prints objects, whole command through `tsx`:

| Build | Time | File |
|---|---|---|
| `--ir -O0` | 17.6 s | 80 KB |
| the same with `--cache-dir`, first time | about 80 s | 3 MB |
| the same, later | 8.7 to 9.2 s | 3 MB |

## Acceptance criteria

- [x] Programs on the library print what node prints (`tests/issue-9263-compiled-console.test.ts`)
- [x] What does not fit is compiled as before, and without a store nothing changes
- [x] A damaged file is compiled again
- [x] Code quality: one cache directory for functions and libraries, no second way to compile a library
