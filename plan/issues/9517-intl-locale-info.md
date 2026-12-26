---
id: 9517
title: "Intl.Locale: getCalendars, getWeekInfo and the other methods that tell what is usual for a locale"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8843, 8873, 9333]
---

# The methods of Intl.Locale-info

## Problem

`Intl.Locale.prototype` has no `getCalendars`, `getCollations`, `getHourCycles`, `getNumberingSystems`, `getTextInfo`, `getTimeZones` and
`getWeekInfo`. They are step 4 of #9333, and the 52 files of `intl402/Locale/prototype/get*` fail without them.

## Implementation Plan

| What | Where |
| --- | --- |
| Four more pinned files of CLDR 48.2.0: weeks, hours, calendars, scripts | `assets/intl/pinned-input`, read by `scripts/generate-intl-locale-data.mjs` |
| Tables by region, packed as the others | `src/stdlib/intl/locale-info-data.ts`, written by `scripts/generate-intl-stdlib-data.mjs` |
| The answers | `src/stdlib/intl/locale-info.ts` |
| The methods | `src/stdlib/intl/locale.ts` |

- Which region counts: the keyword `rg`, the region of the tag, the keyword `sd`, the likely region, the world.
- Collations and numbering systems need data of a language. The library has English alone (#9333), so every locale gets the answer that
  the specification gives for a language without data: `emoji` and `eor`, `latn`.
- Quality: one reader for the supplemental files of CLDR instead of a copy per file, one `splitList` for the lists of `supportedValuesOf` and
  of the new tables, and `writeGenerated` instead of a second way to write and check a file.

## Results (2026-12-25)

- The 52 files pass, in node and compiled (IR path, standalone, main c907add871 with this change).
- Calendars, hours, weeks and directions are those of node 25 for 1,066 tags: every locale of CLDR, and every region with `en` and `und`. One
  differs: for `und-001` node says `h12` where CLDR says 24 hours.
- The time zones are those of `Intl.supportedValuesOf("timeZone")`, with the names of today (`Asia/Kolkata`; node: `Asia/Calcutta`). That list
  lacks `Europe/Busingen` and `America/Danmarkshavn`, so `getTimeZones` lacks them too.
- A program with `Intl.Locale` gets 10 KB more text for the tables. Programs without it do not change.

## Acceptance criteria

- [x] The 52 files pass compiled.
- [x] The answers are compared with node for all regions.
- [x] No second reader of CLDR files and no second splitter of lists.
