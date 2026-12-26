---
id: 9527
title: "Temporal: time zones with a name"
status: done
completed: 2026-12-25
assignee: ttraenkler/session-failure-causes
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: stdlib
language_feature: temporal
goal: ir-full-coverage
sprint: current
related: [9515, 9509, 8527, 9333]
---

# #9527 — Time zones with a name for Temporal

## Problem

`Temporal.Now.zonedDateTimeISO("Europe/Berlin")` throws a RangeError: the library in `src/stdlib/temporal/` knows UTC and
fixed offsets only. After the calendars (#9515) this is the largest cause of failures in `intl402/Temporal`: 119 of the
2,017 files, for example `test262/test/intl402/Temporal/ZonedDateTime/links.js`.

## Implementation Plan

1. `scripts/generate-temporal-time-zones.mjs` writes `time-zone-data.ts` from the tables that Intl already uses
   (`third_party/formatjs/data/time-zones.json` and CLDR's groups of names). No second source of time zones comes in.
2. `named-time-zone.ts`: names, primary identifiers, offsets and changes, in whole seconds. A zone is read when a program
   first uses it.
3. `time-zone.ts`: which exact time a wall-clock time means. The offsets a day before and a day after decide it, so UTC,
   fixed offsets and names share one path.
4. `zoned-arithmetic.ts` and `duration-relative.ts`: days that are not 24 hours long.
5. The options `disambiguation` and `direction` had only been checked. Now they count.

Quality: only `named-time-zone.ts` knows how a zone is stored. What Intl and Temporal both need (`lookup` in a table held as
text, `append`, `positionOf`) moves from `src/stdlib/intl` to `src/stdlib/shared`.

## Result (2026-12-25)

test262 in node (`intl402/Temporal`), before is #9515:

| Type           | Files | Fail before | Fail after |
| -------------- | ----- | ----------- | ---------- |
| PlainDate      | 493   | 14          | 12         |
| PlainDateTime  | 483   | 19          | 13         |
| PlainYearMonth | 327   | 11          | 11         |
| PlainMonthDay  | 90    | 11          | 11         |
| ZonedDateTime  | 583   | 115         | 14          |
| Duration       | 21    | 17          | 1          |
| Instant        | 17    | not run     | 13         |
| Now            | 3     | not run     | 0          |

Every file that still fails tests `toLocaleString`. `built-ins/Temporal` has no failure, as before.

Against the IANA database 2026f, compiled with `zic`: 598 names, every change until 2037, 760,000 checks of offsets,
neighbouring changes, all four disambiguations and starts of days. The only differences are `EST5EDT`, `CST6CDT`, `MST7MDT`
and `PST8PDT` before 1967: CLDR and test262 make them other names of `America/New_York` and so on, while the IANA database
gives them a simplified history since 2026d.

Speed in node: UTC and fixed offsets are within the spread of two runs of the same code. A named zone costs up to twice
the time of UTC per operation.

Compiled to Wasm on the Prepared path, 80 sampled files, 66 of them from `intl402/Temporal` and most of those on changes of
the clock: all pass. The compiled library that the test runner links grows from 6.54 MB to 7.46 MB, most of it the table of
the zones, which its stored source repeats. Temporal is not reachable from a program compiled with the CLI yet.

## Left

`toLocaleString` through Intl, which belongs to #9333.
