---
id: 9729
title: "compile() and the command line give a program Temporal and Intl"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: critical
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler
language_feature: Temporal, Intl
goal: ir-full-coverage
parent: 9333
related: [8373, 8873, 8908, 9177, 9390, 9586]
# 2026-12-26: generated text of the library; it passes 1,500 lines because `Date.now` became a part of its own.
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
---

# `Temporal` and `Intl` without the test runner

## Problem

Both libraries are complete for test262, and the release (0.73.0) refuses both names: `program-needs.ts` takes every name of
`STANDALONE_ABSENT_GLOBAL_NAMES` for one that only a host has. Behind the check:

- `Intl` is joined to every compile already (`suppliesOf`), so only the check stood in its way.
- `Temporal` came from `scripts/`, by the test262 worker and the `js2` executable. The package had no text of it.
- A language without data gives English without a word. ECMA-402 wants that at run time, but whoever compiles should know.

## Implementation Plan

| Part | Where |
|---|---|
| The text of `Temporal` is generated as those of the other libraries | `scripts/build-realm-libraries.mjs` writes `src/stdlib/generated/temporal-library.ts`; the new module `temporal/global.ts` defines the global |
| It is one of the compiler's own libraries, and `Temporal` and `Intl` are names that js2 has itself | `src/compiler/temporal-library.ts`, `GLOBAL_LIBRARIES` and `LIBRARY_GLOBALS` in `src/compiler/global-libraries.ts` |
| The checker's errors for the namespace `Temporal` and for `toTemporalInstant` are none | `missesLibraryName`, `src/compiler/realm-library-supply.ts` |
| Warnings for languages without data, and for the first locale that only run time knows | `missingLanguages`, `src/compiler/intl-library.ts`; `languageWarnings`, `src/ir-option/compile.ts` |
| A program with `Intl` alone needs no clock where it formats no date | `Date.now` moves from `shared/intrinsics.ts` to `temporal/intrinsics.ts` |

Quality: one source of the library's text. `scripts/test262-realm-libraries.mjs` and the esbuild plugin that replaced it in the executable
go, as does the second copy of `linkedModule`.

## Acceptance criteria

- `compile(source)` and `js2wasm file.ts` build and run programs with `Temporal` and `Intl`, on `standalone` and on `linear`.
- A program that names neither keeps its bytes.
- The JSR package stays in its budget.

## Result

RESULT
