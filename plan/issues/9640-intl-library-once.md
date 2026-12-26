---
id: 9640
title: "A test262 run compiles the Intl library once instead of once per file"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: testing
language_feature: Intl
goal: ir-full-coverage
related: [8759, 9333, 9413, 9644]
---

# A test262 run compiles the Intl library once instead of once per file

## Problem

Step 1 of #9333. Each of the 3,335 files of `intl402` compiles the parts of the library it names: 20 to 75 s. Temporal's library is compiled
once per run (#8759, #9413) and every file is put on it. Intl's could not be, because its text depends on the program (#9586).

## Implementation Plan

- `src/compiler/intl-library.ts`: `completeIntlLibrary()` is the text with every language and every part but `Temporal.prototype`.
  `intlLibrary` takes the compiled one as the supply, and keeps the program's own text beside it for a program that needs another library too
  (`demandedLibraries`, #9338).
- `src/test262/test262-prepared-entry.ts`: `libraryName` says which library a source is, so that Intl's does not join itself.
- `scripts/test262-realm-libraries.mjs`: `compiledTest262Libraries` lists both, for the worker, the prewarm script and the check in CI. The
  job of #9413 compiles both.
- `third_party/formatjs/bigdecimal/index.ts`: its `isNaN` gets another name than the global one, which a library may not bind.

A file with Temporal and Intl still compiles both texts: a program is on at most one compiled library.

In a compiled run a file finds every language. A user's build finds the ones its strings spell (#9586). `intl402` has no test that a language is
absent.

## Acceptance criteria

- The sample gives the same verdicts from the text and on the compiled library.
- `tests/issue-9640-intl-library-once.test.ts`: which programs are put on it, and that a program keeps its own text.

## Result

Measured 2026-12-26 on 4 cores, 53 files of `intl402` without Temporal, two workers:

|                                  | from the text | compiled library |
| -------------------------------- | ------------: | ---------------: |
| compile time per file, both modes |        55.0 s |           14.3 s |
| pass                             |            53 |               50 |

The text run had PR 9457 (a proxy as options), the three files that differ need it. Other programs ran beside the second run. Alone, one
compile takes 3.5 to 4 s. Both libraries compile in 118 s; Intl's has 23.7 MB.
