---
id: 9390
title: "The Intl tests share one compiled library, and a date formatter prepares only what it uses"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: test262
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8759, 8873, 9306, 9333]
---

# One compiled library for the 3,357 files of `intl402`

## Problem

Since #8873 a program that names `Intl` compiles the library with itself: 40 to 80 s, and more than 1 GB for all of it. For test262 that
is 3,357 files. 2,029 of them are about Temporal and some name both, but a program can be on one compiled library only (#8759).
The first `new Intl.DateTimeFormat()` of a compiled program took 6.5 s: it read all 2,310 patterns of English and looked up the
interval patterns of each.

## Implementation Plan

| Part | Where |
|---|---|
| One library with Temporal and all of `Intl` for runs with `TEST262_REALM_LIBRARY=compiled` | `wholeRealmLibraries`, `scripts/test262-realm-libraries.mjs`. The bundler joins the two texts, because both declare the shared modules |
| The check of a shard (#9413) asks for the same library | `scripts/check-test262-realm-library.mjs` |
| A library that the caller brings replaces the compiler's own with the same global | `present`, `src/test262/test262-prepared-entry.ts` |
| A format is read by a matcher as the fields of its skeleton; only the selected one gets patterns and intervals | `formatCandidate` and `completeFormat`, `third_party/formatjs/ecma402-abstract/DateTimeFormat/skeleton.js` |
| The styles of a calendar and its interval patterns are parsed when they are first read | `prepareCalendar`, `third_party/formatjs/intl-datetimeformat/locale-data.ts` |

Quality: the lazy getters that each of the 2,310 formats had for its ranges go, and with them the second way to build a format.

## Result

2026-12-25, 4 cores, Node 24, not optimized, compiler from source:

| | Library compiled with the program | Library compiled before |
|---|---|---|
| `typeof Intl` | 14.5 s | 4.6 s |
| `NumberFormat` | 40 s | 8 s |
| `DateTimeFormat` | 53 s | 8 s |

Compiling the library takes 3.6 minutes and 3.7 GB, once for each compiler. On main of the evening (552b9ba5a), with the bundled
compiler: 1.6 minutes, and a file of `intl402` compiles in 3 to 8 s.

The first `DateTimeFormat` of a program takes 2.2 s instead of 6.5 s at run time, a further one about 0.05 s.
In 4,000 random choices of options, `format`, `formatToParts`, `formatRangeToParts` and `resolvedOptions` give what they gave before, except for
ranges in the calendar `iso8601`, which now use that calendar's own interval patterns, as node does (`2001-09-09, Sunday 01–02`).

A sample of `intl402` on the IR path, every 20th file, two workers, on the compiled library: of the 62 files outside `intl402/Temporal`, 47
pass. 7 of the 15 others include `testIntl.js`, which reads `RegExp.$1` when it starts, and the realm has no such value. A file compiles in
10 to 16 s, one with `testIntl.js` in 40 s. Of the first 22 files of `intl402/Temporal`, 2 pass: most need a calendar other than ISO 8601.

The job that compiles the library for the shards of a full run (#9413) builds and checks this one instead of Temporal's. Four workers with
1 GB of heap each, 25 files: the 20 of `built-ins/Temporal` compile as fast as on the library with Temporal alone (256 s and 255 s in
all), the five of `intl402` in 5 to 8 s instead of 12 to 24 s.

## Limits

- A program on a compiled library has no other library, so one that also names a timer is refused by name.

## Acceptance criteria

- [x] A file of `intl402` that names Temporal and `Intl` runs on the compiled library.
- [x] Dates give the same results as before, `iso8601` ranges those of node.
- [x] Code quality: one way to build a format, no second mechanism for compiled libraries.
