---
id: 9606
title: "toLocaleString, localeCompare and the locale case methods answer as Intl does"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: stdlib
language_feature: Intl
goal: ir-full-coverage
parent: 8873
related: [8142, 8590, 8843, 8873, 9390]
---

# The methods that ECMA-402 defines outside `Intl`

## Problem

Measured 2026-12-25 on main 552b9ba5a, target standalone:

| Program | Before |
|---|---|
| `(1234.5).toLocaleString()` | `1234.5`, without a comma |
| `(1234.5).toLocaleString("en", { style: "percent" })` | ignores the options |
| `12345678n.toLocaleString()`, `new Date(0).toLocaleString()` and the two other methods of dates | aborts |
| `"a".localeCompare("b")` | does not compile, or aborts |
| `"i".toLocaleUpperCase("tr")` | aborts |
| `[1.5].toLocaleString("en", options)` | does not give its elements the arguments |

## Implementation Plan

The library of `Intl` (#8873) gets the methods as parts of their own. A program gets the parts that its reads of these names need.

| Part | Where |
|---|---|
| The methods, on the abstract operations that the constructors already use | `third_party/formatjs/locale-methods/` |
| Numbers, BigInts and dates in English without options: 1 to 3 KB of text that need no data of `Intl` | `english-number.ts` and the files `*-en.ts` there |
| The case rules of Lithuanian, Turkish and Azerbaijani | `case.ts` there |
| The build knows `Intl` itself as a part, so a program without that name does not get the object | `MEMBERS`, `scripts/build-intl-library.mjs` |
| Which parts a program needs: by the arguments of the call and by the type that declares the method | `localeMethods`, `src/compiler/locale-methods.ts` |
| A library joins a program that needs it but names none of its globals | `isNeeded`, `demandedLibraries` |

Reused: `createNumberFormat`, `InitializeDateTimeFormat`, the collator, `CanonicalizeLocaleList`. Moved to files of their own so that a
small program does not carry the rest: `definePrototype` and `combiningClass`. Removed: the special case for the base modules in the build.

Acceptance:

- the files of test262 for these methods pass in node with the library (`intl402` and `built-ins`);
- the small parts answer as the whole library does;
- compiled programs agree with node;
- a program without these names keeps its bytes.

## Limits

- Only English is there, as in `Intl` (#8873). `(1.5).toLocaleString("de")` writes English until the other languages are.
- A name that is put together at run time (`x["toLocale" + "String"]`) names nothing, as for every library.
- Where a type is wrong (`any` cast to `number` holds a date), the program lacks the part and aborts.

## Result

2026-12-25, Node 25.9, 4 cores, not optimized, on the branch of #9390 joined with main of 22:50Z:

- The files of test262 for these methods pass in node with the library, but the German one (`BigInt/.../de-DE.js`) and two that need
  `$262.detachArrayBuffer`. `intl402/DateTimeFormat/date-time-options.js` passes now too. Not yet run on the IR path.
- The English parts answer as node for 11,068 texts of numbers, BigInts and dates.
- `(1234.5).toLocaleString()` compiles in 2.2 s to 224 KB; with a currency 11 s and 1.25 MB; `localeCompare` 8 s and 1.18 MB; a date
  with options 13 s and 2.25 MB.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
