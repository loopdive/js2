---
id: 10304
title: "Make large literals of constants from their JSON text"
status: in-progress
created: 2026-12-28
priority: high
feasibility: medium
goal: npm-library-support
related: [8363, 9357]
---

## Problem

`mime-db` is one object literal of about 2,500 entries. Lowered as code it is one function without a branch that creates
every object and defines every property, about 560 bytes per entry after optimization. The time and the memory of
wasm-opt and clang grow with the square of such a function: 300 entries took 29 s with `--native`, 1,200 took 112 s and
more than 2.1 GB, and the program for the package `mime-types` ended with "clang failed" on a machine with 16 GB.

## Implementation Plan

- `src/ir/objects/constant-literal-text.ts` (new) writes a literal as JSON text if every part is a constant JSON has:
  strings, numbers, `true`, `false`, `null`, `!0`, `!1`, and object and array literals of these. `__proto__: v`,
  accessors, methods, spreads, shorthands, holes and computed keys that are no constants keep the code as it was.
- Large means 500 properties and elements together. With 75 entries like those of `mime-db` (450) the text is 3 KB larger
  than the code, as the parser counts; with 150 entries (900) it is 23 KB smaller (WASI, `-O`).
- `lowerObjectLiteral` and `lowerArrayLiteral` ask `lowerConstantLiteral` of that module where the realm owns the literal
  (`preparedRealmLiteral`). A literal that is a struct or a proven array has a layout and is left alone
  (`SealedSites.hasLayout`).
- The value is one call, `CONSTANT_LITERAL_HELPER`, which legalizes to the call of the realm's JSON parser that
  `JSON.parse` makes without a reviver (`js.object.json-parse`). It never looks up the name `JSON`, so a program that
  replaces `JSON.parse` changes nothing.
- Code quality: no second parser, no second walk over constants (`constantStringValue`, `numericLiteralValue`,
  `objectLiteralDataPropertyName` exist), one helper call for objects and arrays; `isLiteralCall` joins the two calls
  that make a literal's object where a value's kind is asked.

## Verification

`tests/issue-10304.test.ts` compares with Node on WasmGC and linear memory: key order, integer and duplicate keys, `-0`,
lone surrogates, prototypes, a new object at each evaluation, literals that must stay code, and the size per entry.

Measured on 2026-12-28 with 4 processors:

| program                   | before              | after          |
| ------------------------- | ------------------- | -------------- |
| 1,200 entries, WASI, `-O` | not measured        | 176 KB         |
| `mime-types`, `--native`  | "clang failed"      | 111 s, 2.78 MB |

## Open (paused on 2026-12-28)

A fresh review found no wrong answer, but a loss of speed: a large literal that is evaluated again and again is parsed
again each time. A table of 600 strings inside a function called 1,000 times takes 1,715 ms instead of 176 ms (WASI,
wasmtime 41, without `-O`); an array of 600 strings 507 ms instead of 63 ms. Do not merge before this is solved.

- Ideas: use the text only for a literal that runs once. `runsOnce` in `src/ir/analysis/object-flow/contexts.ts` knows
  start-up code; check that the wrapper function of a bundled CommonJS module counts. Otherwise split the code of a
  large literal into several functions, which keeps its speed and ends the quadratic growth.
- Also from the review: put `isLiteralCall` after `isArrayLiteralCall`; reuse the keyword arms of
  `primitiveToStringValue`; drop the annotation of `setsPrototype`; test a replaced `JSON.parse`; say that the size was
  measured on object entries.
