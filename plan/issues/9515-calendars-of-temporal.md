---
id: 9515
title: "Temporal: the 15 calendars besides iso8601"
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
related: [9509, 8373, 8908]
---

# #9515 — The calendars of Temporal

## Problem

The report's largest bucket of failures, 1,644 errors without a readable text, comes from `intl402/Temporal`. With the
texts of #9509, 21 of 28 sampled files fail because the library in `src/stdlib/temporal/` knows only iso8601. It takes
`gregory` as a name and refuses to compute with it.

## Implementation Plan

1. `calendars/calendar-system.ts`: a calendar describes one year at a time, by its first day and the lengths of its
   months. Dates, months, differences and month codes follow from that in one place, for every calendar.
2. One module per family: calendars of the sun, Islamic, Hebrew, Chinese and Korean. `eras.ts` has the eras as data,
   `registry.ts` the identifiers.
3. `calendars/arithmetic.ts` and `calendars/resolution.ts`: the calendar part of `add`, `until`, `from` and `with`, after
   the proposal intl-era-monthcode.
4. `calendar-getters.ts`: what a getter returns, asked by all five types. It replaces the check for iso8601 that each
   getter of each type had.
5. ISO dates keep their own path, with no measurable loss.

Quality: a calendar adds a description, no arithmetic of its own. No calendar is named outside `calendars/`, but for the
two rules that the specification itself ties to a name.

## Sources of the tables

- Umm al-Qura 1300 to 1600: ICU 78.
- Chinese 1900 to 2100: npm `lunar-javascript` 1.7.9. ICU 78 has 11 of these years wrong, among them the New Year of 2027
  and the leap month of 1987.
- Korean 1900 to 2050: npm `korean-lunar-calendar` 0.4.0.

Beyond the tables the specification leaves the approximation open. The library uses the mean moon and the mean sun there.

## Result (2026-12-25)

test262 in node (`intl402/Temporal`), before on 2d8ee2488b and after:

| Type           | Files | Fail before | Fail after |
| -------------- | ----- | ----------- | ---------- |
| PlainDate      | 493   | 466         | 14         |
| PlainDateTime  | 483   | 456         | 19         |
| PlainYearMonth | 327   | 302         | 11         |
| PlainMonthDay  | 90    | 53          | 11         |
| ZonedDateTime  | 583   | 548         | 115        |
| Duration       | 21    | 19          | 17         |

All that still fail need a named time zone or `toLocaleString`. `built-ins/Temporal` has no failure, as before.

Compiled to Wasm on the Prepared path, 126 sampled files: 119 pass, 7 fail, all 7 at a named time zone.

Against ICU 78, 6,000 random dates in each calendar: no difference, but for the Chinese years that ICU has wrong and
Korean years after 2050.

Speed in node, best of 12 rounds of 20,000 calls: every ISO operation is within the spread of two runs of the same code.
The compiled library grows by 3 % (6.36 MB to 6.54 MB).

## Left

Time zones with a name, and `toLocaleString` through Intl.
