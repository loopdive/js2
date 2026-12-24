---
id: 8969
title: "Prepared path: RegExp literals longer than one constant array"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: regexp
goal: npm-library-support
sprint: current
parent: 7369
related: [8584, 8640, 8906]
---

# A RegExp literal longer than one constant array compiles on the Prepared path

## Problem

`compileRegExpLiteralTable` refuses a literal whose program, class table or names table has more than 8,192 words
("RegExp literal exceeds constant-array storage", main 42f3afe223, 2026-12-24): V8 takes at most 10,000 operands in one
`array.new_fixed`, and each table is a global's constant initializer. The npm packages he (37,977 words: one alternative
per HTML entity) and marked (149,868 words: Unicode properties) stop there.

## Implementation Plan

- `src/backend/wasmgc/resources/native-regexp-literals.ts`: a table of more than one chunk gets a nullable global and a
  function that assembles it from chunks at its first read. `regExpI32ArrayInstrs` already writes the chunks for the
  direct-AST path (its `scratchLocal`), so there is no second writer. A long names table gets such a slot too; a short
  one stays where the literal is created.
- `src/runtime/wasmgc/values/made-once-body.ts` (new): the body "make at the first call, then answer the global", taken
  out of `buildOversizedNativeStringFlat`, which does the same for long strings.
- `src/regexp-compiler/literal-table.ts`: the refusal goes, and with it the only use of a backend's limit there.
- Equal tables keep sharing one slot (#8584), so the words of a long one stand in the binary once.

Acceptance: Node's answers for long programs, class tables and names; every other program keeps its bytes. Quality: one
place knows the chunk rule of a slot (`isLong`), one function writes the arrays, one the lazy body.

## Result

- he: 3 of 3 sample calls are Node's (1,050,477 bytes; its table of entities is part of that). It was refused.
- marked compiles (4,248,987 bytes) and stops in its initializer at a later gap: a `replace` in its RegExp builder; it
  also needs `Number.parseInt` as a member (PR 8827).
- `tests/issue-8969-large-regexp-literals.test.ts`: each table beyond the limit and at it, two long literals in
  different functions, and the names table that made the first version overflow the compiler's stack.
- `scripts/prepared-byte-identity.mts`: all 805 outcomes are those of main (0adeb0f6b3, 2026-12-24).

## Left out

One table is made in one function, and V8 takes at most 7,654,321 bytes per function. A pattern of more than about a
million words, such as `/(?:a{1000}){1000}/`, is still refused, by the validation of the emitted module.

A long program takes 2 to 4 bytes per word in the code section. A data segment (`array.new_data`) would be smaller; the
module model has no passive data segments.
