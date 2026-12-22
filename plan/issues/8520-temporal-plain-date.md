---
id: 8520
title: "Temporal library: Temporal.PlainDate and durations relative to a date"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8341, 8373, 8375, 8504, 8516]
depends_on: [8375, 8504, 8516]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.PlainDate and durations relative to a date

Step T3 of #8341, on top of #8516. It adds `Temporal.PlainDate` with everything but the conversions to PlainYearMonth and
PlainMonthDay, and the option `relativeTo` of `Temporal.Duration` for a date. A `relativeTo` with a time zone still throws
the `Error` of #8516; it comes with `Temporal.ZonedDateTime`. As before, a program sees the library only when the
mechanism of #8373 exists, so no test262 file turns green by this issue.

## Implementation Plan

### Measurement

`test/built-ins/Temporal/PlainDate` has 652 files. A text search on 2026-12-22 finds PlainDateTime in 45, PlainYearMonth in
10, PlainMonthDay in 9 and ZonedDateTime in 61 of them. 84 files of `Temporal/Duration` wait only for this type (table in
#8516).

### Target structure

The arithmetic goes into modules that know no type. PlainDateTime, ZonedDateTime and the month types use the same ones.

| Module | Concern |
| --- | --- |
| `iso-calendar.ts` (grows) | a date by itself: regulate, compare, add days, day and week of the year, limits |
| `calendar-id.ts` (grows) | the calendar of a value or of a string, and the RangeError for a calendar without arithmetic |
| `calendar-date.ts` | CalendarDateAdd and CalendarDateUntil |
| `calendar-fields.ts` | PrepareCalendarFields, CalendarMergeFields, CalendarDateFromFields |
| `duration-relative.ts` | the difference of two dates and times, RoundRelativeDuration, TotalRelativeDuration |
| `relative-to.ts` | GetTemporalRelativeToOption |
| `plain-date.ts` | the type |

`duration-relative.ts` works on a date with a time, not on a date. So `Temporal.PlainDateTime` can call it as it is. The
zoned form gives other exact times for the same dates: only the function `epochAfter` has to learn the time zone, and
NudgeToZonedTime comes beside NudgeToDayOrTime.

Changed for a second user, not copied:

- `rounding.ts`: ApplyUnsignedRoundingMode is one function. It takes the side of one half on which a value lies, which
  numbers and exact times can both tell.
- `time-duration.ts`: the bit-by-bit quotient of `total` takes any two time durations. A month as the divisor has no
  fixed length.
- `options.ts`: GetDifferenceSettings takes the unit group.
- `iso-parse.ts`: "a string of any Temporal type" is one function for time zones and calendars.
- `epoch.ts`: GetUTCEpochNanoseconds without the range check, since a date can lie one day before the first instant.
- `plain-date-time.ts`: the getters of the fields, which the results of `toPlainDateTime` are read with.

### Decisions

- Only iso8601 has arithmetic. Any other known calendar can be named, kept and printed; its fields and arithmetic throw a
  RangeError.
- CalendarDateUntil computes the months from the year and month numbers instead of counting up. The day of the first date
  counts as it is, also in a month that lacks it.
- NudgeToCalendarUnit follows the text with ComputeNudgeWindow: where the first window does not contain the end because a
  month lacked the day, the next one does. The js-temporal polyfill 0.5.1 has the older text and differs there.

### Verification

- Node: the 652 files, the 540 of Duration, and the files of the earlier types; random calls against the polyfill.
- Prepared path: one program with every method, and a value check with 11 calls per operation.

### Acceptance

- Every PlainDate file that fails in Node needs PlainYearMonth, PlainMonthDay, or a method of PlainDateTime or
  ZonedDateTime. Every Duration file that fails needs a time zone or PlainMonthDay.
- The compiled programs give Node's answers, with no abort body in the library.
- No size grant. No operation exists twice.
