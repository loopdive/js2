---
id: 9615
title: "DateTimeFormat writes dates in all calendars that Temporal knows"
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
related: [9333, 9515, 9586, 9594]
# 2026-12-25: a generated file, one line for each text of data; the calendars add a line for each of the 23 locales.
loc-budget-allow:
  - src/stdlib/generated/intl-library.ts
---

# DateTimeFormat writes dates in all calendars that Temporal knows

## Problem

`new Intl.DateTimeFormat("en", { calendar: "hebrew" })` answers with the Gregorian calendar, and `th` has it as its usual one. Temporal has 15
calendars since #9515. 16 files of `intl402/DateTimeFormat` and 9 of `intl402/Temporal` need them here too.

## Implementation Plan

- **Data**: `import-locales.mjs` writes `data/<locale>/calendars` from the 14 packages `intl-datetimeformat-calendar-*`. Values that several
  calendars share are written once.
- **Smaller data for every program**: the patterns that join a date and a time follow from the two. `combined-formats.js` makes them, for the
  import (which checks that nothing is lost) and for the library. `datetimeformat` halves, which pays for the calendars.
- **Arithmetic**: `calendar-dates.ts` asks `src/stdlib/temporal/calendars`. No second table of the Chinese years.
- **Who gets it**: `src/compiler/intl-library.ts` adds the part for a program that formats dates and names a calendar, `supportedValuesOf` or a tag
  of Thai. Every other program keeps the Gregorian calendar alone.
- `locale-match.ts` compares an option in lower case (`{ calendar: "ISO8601" }`).
- `supportedValuesOf` lists the calendars, and the collations that came with the languages of #9586.

## Acceptance criteria

- All files of `intl402/DateTimeFormat` pass in node with the library but the one with a second realm and the two with a named time zone in
  Temporal (#9527); in Temporal only those with a named time zone fail.
- A program that names no calendar gets none of the new data.

## Result

Compared with node 25 in 8 languages, 15 calendars, 10 styles and 7 dates, 8,408 of 9,600 texts are the same. The others are ranges, where
FormatJS joins the parts by other patterns (also for the Gregorian calendar, #9333 step 6), and:

- the day in a Chinese date is `11`, not `十一`: the packages do not say that the field has digits of its own;
- the short era of `roc` in German (`vdR`).
