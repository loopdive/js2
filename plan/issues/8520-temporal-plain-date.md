---
id: 8520
title: "Temporal library: Temporal.PlainDate and durations relative to a date"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
| `calendar-fields.ts` | PrepareCalendarFields for any list of fields, CalendarMergeFields, CalendarDateFromFields |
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

## Results

2026-12-22, on the branch of this issue. In the first column the library's source runs in Node with the test262 harness. The
test262 runner was not used, and the library was added by hand.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 652 files of `built-ins/Temporal/PlainDate` | 625 | not run |
| the 540 files of `built-ins/Temporal/Duration` | 478 | not run |
| the 465 files of `built-ins/Temporal/Instant` | 465 | not run |
| the program of the issue test, every method, 85 answers | equal to a literal | equal to Node, no abort body |

The pre-push hook compiles the program. The programs of Duration and Instant ran compiled at b14d7f1365, before the last
change of this issue. Of the 27 PlainDate files that fail in Node, 22 need
PlainYearMonth or PlainMonthDay and 5 need methods of PlainDateTime or ZonedDateTime. The 62 Duration files need a time zone or
PlainMonthDay. The planned value check was not run compiled.

Cost, one run on a loaded machine with the compiler of 7dea763bf9: the library up to this type, without a program, takes
31.1 s of compile CPU and 703,916 bytes. Up to PlainTime it takes 13.9 s and 532,004 bytes. That run was before the fix of the two
function bodies that aborted.

**Planted faults** (Node, one at a time), after the kinds that the review of #8527 found unnoticed there. Neither the test262
files nor the program noticed these. The program now has a case for each:

| Fault | Case |
| --- | --- |
| a getter does not ask the calendar | all 15 getters with the calendar gregory |
| `add` or `until` does not ask the calendar | the same calendar |
| `until` reads the options before it compares the calendars | two calendars, and a Symbol as `largestUnit` |
| `until` compares equal dates before the calendars or the options | equal dates with two calendars, or with `largestUnit: "hour"` |
| `relativeTo` does not constrain a property bag | February 31 |

One of them was a fault of the library: two equal dates with the calendar gregory threw a RangeError in `until`, where the
text returns the empty duration before it asks the calendar (DifferenceTemporalPlainDate, step 5). It is fixed.

## Where the polyfill differs: rounding to a month that lacks the start day

The rule is in ComputeNudgeWindow and NudgeToCalendarUnit (`sec-temporal-computenudgewindow`,
`sec-temporal-nudgetocalendarunit`). Rounding to months or years looks for the two neighbouring whole months around the end
of the duration. The first guess counts whole months with the day of the start. January 31 has no counterpart in February,
so the guess for the end February 29 is the window from January 31 to February 29. One hour later the end lies outside that
window. The text then moves the window on by one step, to February 29 until March 31. The js-temporal polyfill 0.5.1 has
the older text, which keeps the first window.

`Temporal.Duration.from({ months: 1, hours: 10 }).total({ unit: "months", relativeTo: "2020-01-31" })`:

| | Answer | Meaning |
| --- | --- | --- |
| library, specification, test262 | 1.0134408602150538 | 1 + 10 hours of the 31 days that follow |
| polyfill 0.5.1 | 1.014367816091954 | 1 + 10 hours of the 29 days before |

Random calls (Node, 2026-12-22) showed no other kind of difference.

No test262 file expects the polyfill's answer. Of the 652 PlainDate and 540 Duration files, two reach the moved window,
`Duration/prototype/round/rounding-window.js` and `Duration/prototype/total/rounding-window.js`. They were written for this
rule, pass with the library and fail with the polyfill. No other directory has such a file.

## Forms that the Prepared path refuses

An addition to the table of #8375. Found on 7fc6ff9a0c on 2026-12-22.

| Form | What happens | What the library does | Open fix |
| --- | --- | --- | --- |
| `c ? { a: 1 } : { a: 2 }`, an object literal in both arms | the function body aborts | two `return` statements | #8492, PR 8518: the form works on 52d357d6d2 |

One literal and `undefined`, or one literal and a parameter, work.

## What each type pulls in

Counted on 2026-12-22 over the imports of values in the 32 modules of the library, without `index.ts`.

| Type | Modules | Lines | Not needed |
| --- | --- | --- | --- |
| `Temporal.PlainDateTime` (getters only) | 15 | 1378 | everything of Duration, time zones, the arithmetic |
| `Temporal.ZonedDateTime` (three getters) | 17 | 1498 | the same, but not time zones |
| `Temporal.Duration` | 27 | 2877 | the modules of the other five types |
| `Temporal.PlainTime` | 28 | 3098 | Instant, PlainDate, PlainDateTime, ZonedDateTime |
| `Temporal.Instant` | 29 | 3113 | PlainDate, PlainDateTime, PlainTime |
| `Temporal.PlainDate` | 31 | 3568 | Instant |

Six modules hold a type and only that. But a program that uses one type cannot leave out much. `since` and `until` return
a Duration, a Duration has `round` and `total`, and these need dates and their calendar as soon as `relativeTo` is given.
So PlainTime saves four of 32 modules. Cutting more needs a decision about methods, not about modules: a program that never
names `relativeTo` could do without `duration-relative.ts`, `relative-to.ts`, `calendar-date.ts` and `calendar-fields.ts`.
