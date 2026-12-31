---
id: 9896
title: "js2 reads type annotations itself"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: checker
goal: ir-full-coverage
sprint: current
related: [9270, 9818, 9854, 9870]
---

# #9896 — What an annotation says, read from the annotation

## Problem

Where js2 wants to know what a TypeScript annotation says, it asks TypeScript's checker for the type and prints or tests
it. The plan to drop the `typescript` package keeps only the parser, so js2 has to read annotations itself. An annotation
is a hint: it says what the author expects, and nothing may rely on it as a proof.

## Implementation Plan

- `src/checker/written-types.ts`: `writtenTypes(checker)` gives for an annotation the kinds of value it allows (number,
  string, function, object and so on), or nothing where it leaves that open. It follows names, aliases with their
  arguments, enums, interfaces and imports. Of the checker it asks only what a name stands for, which js2's own tables
  answer later.
- Its first user is `src/checker/host-functions.ts`, the entries for exported functions of numbers and Booleans. That one
  compared the text TypeScript prints for a type. A result without an annotation still asks the checker.
- Next users: the description of exports (`src/value-bridge-exports.ts`), which another change rebuilds.
- Not read, so open: `keyof`, `typeof`, conditional, mapped and indexed types.

## Acceptance

- On TypeScript's own test programs the reader and the checker agree, or the difference is explained.
- The proving corpus keeps its bytes.
- Quality: one reader, tables for keywords and literals, no second list of type names at its user.

## Result

Measured on 2026-12-27:

- 10,143 of the 12,374 files of TypeScript 5.9.3's `tests/cases` (a time limit cut the rest): 33,450 annotations are read
  as the checker reads them. The reader leaves 1,217 open that the checker does not, most of them mapped types and
  `typeof`. 568 differ: `this` and a generic class without its arguments, which are objects; `Function`, which TypeScript
  calls an object; interfaces that inherit a call signature (about 60); and invalid programs.
- The first 800 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- An exported function with a literal type (`f(x: 0 | 1)`) on the Prepared path was missing for the host. It is there now.
