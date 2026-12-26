---
id: 9587
title: "Prepared path: a program that spells a Unicode property runs on a compiled library"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2019
goal: ir-full-coverage
sprint: current
related: [8635, 8718, 9081, 9390, 9560]
---

# #9587 — Unicode properties of a program on a compiled library

## Problem

Measured on main `4e2d6133c` with PR 9412 (2026-12-26), in the test262 runner with the compiled library of `Temporal` and
`Intl` (#9390): `Function/prototype/toString/built-in-function-object.js` is refused with
`image holds another body of native-realm:regexp-compiler:property`.

The run-time RegExp compiler links the Unicode properties the texts of a program spell (#9081), and its helper `property`
held them in its body. The library spells none, so any program that spells one, as this file's harness does, has another body
of that helper than the library.

## Implementation Plan

As #8718 did for the names of the global object: the properties are data.

- `named-properties.ts`: `namedPropertyTable` builds the table, and `appendNamedProperty` walks it. The body no longer depends
  on the program, and the code per property and per name is gone.
  `countSameUnits` (`env.ts`) compares a name for it and for `propMask`, which had the loop to itself.
- `native-regexp-pattern-compiler.ts` holds the table in a mutable global and fills it with `fillProgramGlobal`, so the start
  of a program on a library stores its own.
- The old path links no properties, so its environment has no table and its output stays the same.

## Result

- The file passes in the test262 runner with the compiled library: 9.5 s to compile.
- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts`, none of which makes a RegExp at run time, and
  for a program of the old path that does. The tests of #9081 compare the properties' members with the host's.
- Not optimized, Node 25.9: a program that makes a RegExp at run time and spells no property is 263 bytes larger
  (112,327 to 112,590), one with `Alpha` 79 bytes larger, one with five properties 651 bytes smaller. 2,000 patterns with
  `\p{ID_Continue}` compile in 28 ms instead of 31 ms.

## Limit

The program's table takes the place of the library's. A pattern the library puts together from its own `\p{…}` stops by name
at run time, unless the program spells that property too. `Temporal` and `Intl` spell none.

## Acceptance criteria

- [x] A program that spells Unicode properties runs on a library that spells none, and so do the patterns the library makes
      of the program's texts.
- [x] A name that shares letters with a listed one is not taken for it.
- [x] Code quality: one walk over data in place of code per property.
