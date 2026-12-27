---
id: 9988
title: "js2 finds the files of a program and the errors in their syntax itself"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [9018, 9554, 9863, 9962]
---

# #9988 — js2's own program

## Problem

js2 has its own parser (#9863), but which files a program has, in which order, and what is wrong with their syntax still
comes from `createProgram` of the `typescript` package. So no compile runs without the package, even where nothing asks its
checker. A file without its types is also checked in as many programs as js2 makes of it.

## Implementation Plan

- `src/checker/program-files.ts`: the files of a program of texts in memory, in TypeScript's order (the library, then each
  file behind those that it imports or references). It follows no `/// <reference types="…" />`: such a file only stands
  elsewhere in the order.
- `src/shared/typescript-only-syntax.ts`: TypeScript's syntax in a JavaScript file, with TypeScript's codes and texts. The
  test for it in `src/shared/typescript-syntax.ts` needs no program any more.
- `src/checker/source-program.ts`: `sourceProgram` holds both and makes TypeScript's program when its checker or its type
  errors are asked for. `SourceProgram` names the nine functions of a program that js2 uses.
- `analyzeMultiSource`, `withoutTypeHints` and `withDeclaredTypes` use it. The path for a single text, projects on disk and
  the language service keep TypeScript's: the old compiler uses them.
- `forEachChild` of `src/ts-api.ts` dropped its third argument (a callback for lists) where the nodes have the method.
- js2's copy of TypeScript's syntax gets seven functions and a table more: 21 KB. `isJavaScriptSyntax` names a test that four
  files wrote out.
- Next: names from tables that js2's own binder makes, then a checker that is only made when it is asked.

## Acceptance

- The same files, order and errors as TypeScript's on npm packages, the same bytes.
- Quality: one place that says what a program is; no second list of TypeScript-only syntax.

## Result

Compared on 2026-12-27 with TypeScript 5.9.3:

- 992 graphs of npm packages (12,400 files): the same files, order and kinds, but for one declaration file in two versions of
  `flatted`, which uses `/// <reference types="../types/index.d.ts" />`.
- 8,000 texts, 6,000 of them with random changes: the same 126,000 syntax errors.
- 103 public compiles and 813 programs of the corpus: the same bytes.
- Analysis of 120 files with 150 functions each: 2.96 and 2.76 s, before 3.17 and 2.97 s (median of 9, two rounds in turn).
