---
id: 9694
title: "The js2 executable starts faster"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: low
task_type: performance
area: compiler
goal: performance
depends_on: [9677]
related: [9316, 9482]
---

# #9694 The `js2` executable starts faster

## Problem

`js2 --version` takes 0.22 s, node 0.03 s. Every start loads the stored state of the compiler, and with it the decoded libraries, what
the compiler remembers of compiling them, and the comments of its own text. With `--cache` that is most of the time of a small
program. The executable also carries only the libraries of every host, so a quick build of a program with `URL` or `Intl` compiles
those from their texts.

## Implementation Plan

- `scripts/compile-executable-libraries.mjs` compiles each library in a process of its own, side by side.
  `scripts/lib/executable-libraries.mjs` lists them for it and for `scripts/js2-executable.mjs`: Temporal, and the images `HOST_IMAGE`,
  `WEB_IMAGE` and `INTL_IMAGE`.
- They are assets of the executable, beside the stored state. A start does not load them, and a program that needs one reads it.
- The bundle has no comments and no spaces. Names stay, as messages show them.
- V8 starts with a young generation of 16 MB, not 1 MB: in a program that makes many objects it was collected at every megabyte.

Acceptance: a shorter start, no slower compile, the same answers.

## Result (2026-12-31, 4-core cloud container, Node 25.9, main at c3ff185da4, medians of nine runs, of five for the slow ones)

| Command | main | this change |
| --- | ---: | ---: |
| `js2 --version` | 222 ms | 118 ms |
| `js2 hi.js` | 314 ms | 207 ms |
| `js2`, 500,000 object literals | 647 ms | 517 ms |
| `js2`, an object printed | 5,594 ms | 5,652 ms |
| the same, `--prefer quick-build` | 1,961 ms | 2,062 ms |
| `URL` and `Temporal`, `--prefer quick-build` | 17,081 ms | 3,688 ms |
| `Intl.NumberFormat`, `--prefer quick-build` | 11,444 ms | 3,476 ms |

With `--cache` the second run takes 123 ms for `hi.js`, 137 ms for the object literals and 143 ms for `URL` and `Temporal`. The
executable has 224 MB instead of 237 MB. Seven programs, each with and without the quick build and with `--cache` twice, print the
same and end with the same exit code as on main, also for an uncaught error and a syntax error.

A quick build that prints an object is 5 % slower: it decodes the library, which was part of the stored state before.

## Left

A small program that starts the compiler only when it has to would save most of the 118 ms for a program from the cache.
