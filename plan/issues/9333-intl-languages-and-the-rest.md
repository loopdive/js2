---
id: 9333
title: "Intl: other languages, Segmenter, calendars, and one compile for all programs"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: implementation
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 6717
related: [6717, 8843, 8873]
---

# The rest of `Intl`

## Problem

With #8873 a program that names `Intl` gets all constructors but `Segmenter`, with English data. Missing, by the files of `intl402` that need it
(1,328 files without those for Temporal, library in node, 2026-12-25):

| What | Files, about |
| --- | --- |
| `Segmenter` | 79 |
| Other languages (de, es, ja, ko, pl, pt, zh-Hant, en-IN and single others) | 60 |
| `getCalendars`, `getWeekInfo` and the other methods of `Locale` (#9517) | 40 |
| Calendars other than `gregory` | 20 |
| Temporal objects in `DateTimeFormat` and `DurationFormat` | 65 |

And without a file of their own: `toLocaleString`, `localeCompare` and `toLocaleUpperCase` have to agree with `Intl`.

## Implementation Plan

1. **One compile.** A library is compiled for each program that names it: 12 to 74 s and up to 1.4 GB (#8873). Use the store of compiled
   libraries (#9263), so that the files of `intl402` share one. Measure before CI counts the folder.
2. **Languages.** `third_party/formatjs/import-data.mjs` takes them already. A program gets the languages whose tags its source spells, English
   always, and more by an option of the compiler. The patterns of dates are 300 KB for a language: pack them first.
3. **`Segmenter`** on packed tables of the Unicode properties, beside `src/stdlib/intl`. FormatJS builds large regular expressions instead.
4. **Methods of `Locale`** from the CLDR tables for weeks, calendars and hour cycles: done with #9517.
5. **Agreement** of `Number.prototype.toLocaleString` and the others: they call the library where the program has it.

6. **Two differences to node in `DateTimeFormat`**, allowed by ECMA-402 but unexpected: `formatRange` with `{ month: "long", day: "numeric" }`
   over years shows no year, and `{ era, month, day }` adds one.
7. **Types** for our own modules in `third_party/formatjs` (`intl-collator`, `timeZones.js`, `defineService.js`): no check reads them today.

Quality: each step changes one module or adds one, and reuses the packing of `ecma402-abstract/packed.js`.

## Acceptance criteria

- Every file of `intl402` that node passes with the library passes on the IR path, or its cause is an issue of its own.
- A program that uses one language does not carry another.
