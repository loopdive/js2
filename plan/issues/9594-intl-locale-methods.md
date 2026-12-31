---
id: 9594
title: "toLocaleString, localeCompare and their kin agree with Intl"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8873, 9333, 9527, 9586]
---

# toLocaleString, localeCompare and their kin agree with Intl

## Problem

`(1234.5).toLocaleString("de")` answers "1234.5", `"10".localeCompare("9", undefined, { numeric: true })` answers -1 and
`"i".toLocaleUpperCase("tr")` answers "I": the methods of the language ignore the locale and the options, also in a program with `Intl`. The
eight methods `toLocaleString` of Temporal answer the ISO text. 52 files of `intl402` outside Temporal and 97 within test this.

## Implementation Plan

- `third_party/formatjs/locale-methods/` (new), one module for each group: `number`, `date`, `temporal`, `list` (arrays hand the locale to
  their elements), `compare`, `case`. They call the constructors' code on internal slots alone, so no change of `Intl` by the program reaches
  them (`taint-Intl-*.js`).
- `scripts/build-intl-library.mjs`: each group is a part of the library, with the data it needs, beside the parts for the members of `Intl`.
- `src/compiler/intl-library.ts` decides who gets them:
  - a program that calls such a method with a locale or options, also without naming `Intl`: it gets the groups of the methods it calls so;
  - a program with an object of `Intl`: the groups of all methods it names, so that both answer the same;
  - every other program keeps the small methods of the core, byte for byte.
- In TypeScript the type of the receiver picks one group for `toLocaleString`: `Date` brings 270 KB of source that a number does not need.
- `combiningClass` moves out of `intl-collator/normalize.ts` into its own module: the case mapping needs it without the decompositions.

## Acceptance criteria

- The files of `intl402` for these methods pass in node with the library, but for those that wait for other calendars (#9333) or for named
  time zones in Temporal (#9527); a sample passes compiled.
- `built-ins` files that name these methods get no library.
- No second implementation of a format: every group calls what the constructor calls.
