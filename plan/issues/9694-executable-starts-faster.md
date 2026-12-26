---
id: 9694
title: "The js2 executable starts faster"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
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

`js2 --version` takes 0.36 s, node 0.03 s. Every start loads the stored state of the compiler (137 MB). With `--cache` that is most of
the time of a small program. The state holds the text of the bundle (34 MB, a third of it the old compile path, which the
executable cannot use), the decoded libraries, and what the compiler remembers of compiling them.

## Implementation Plan

- `scripts/build-js2-executable.mjs`: the old path is replaced where the compiler imports it (`OLD_PATH`), not only behind the
  test262 entry; the bundle has no comments and no spaces. Names stay, as messages show them.
- `scripts/compile-executable-libraries.mjs` compiles each library in a process of its own, side by side.
  `scripts/lib/executable-libraries.mjs` lists them for it and for `scripts/js2-executable.mjs`.
- A library stays bytes until a program asks for it.
- V8 starts with a young generation of 16 MB, not 1 MB: in a program that makes many objects it was collected at every megabyte.

Acceptance: a shorter start, no slower compile, the same answers.

## Result (2026-12-26, 4-core cloud container, Node 25.9, median of nine runs)

| Command | before | after |
| --- | ---: | ---: |
| `js2 --version` | 356 ms | 205 ms |
| `js2 hi.js` | 763 ms | 546 ms |
| `js2 --cache hi.js`, second run | 426 ms | 186 ms |
| `js2 --cache`, 500,000 object literals, second run | 584 ms | 302 ms |
| `js2 --prefer quick-build`, an object printed | 2,180 ms | 2,155 ms |

The executable has 197 MB instead of 266 MB and is built in 2 instead of about 5 minutes. Checked by hand on it: `Temporal`, `URL` with and
without the quick build, `eval`, an uncaught error, a syntax error, `--keep-warm`, and `--cache` with damaged files.

## Left

Of the 205 ms, node itself takes 30. The rest is mostly TypeScript, which a program from the cache does not need: a small
program that starts the compiler only when it has to would save that too.
