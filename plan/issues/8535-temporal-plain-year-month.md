---
id: 8535
title: "Temporal library: Temporal.PlainYearMonth"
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
related: [8341, 8375, 8516, 8520, 8527]
assignee: "ttraenkler/session-h"
---

# Temporal library: Temporal.PlainYearMonth

First half of step T4 of #8341. It adds one type to the library in `src/stdlib/temporal/`. It turns no test262 file
green by itself: a program sees the library only when #8373 exists.

## Implementation Plan

### What the test files need

`test/built-ins/Temporal/PlainYearMonth` has 509 files (counted 2026-12-22). Six of them name a type other than
PlainYearMonth, PlainDate, PlainTime and Duration.

### Target structure

| Module | Change |
| --- | --- |
| `plain-year-month.ts` | new: the class, `ToTemporalYearMonth`, `AddDurationToYearMonth`, `DifferenceTemporalPlainYearMonth` |
| `slots.ts` | the slots of the type: `[[ISODate]]` and `[[Calendar]]` |
| `iso-calendar.ts` | `ISOYearMonthWithinLimits`: this type has its own limits, a whole month at each end |
| calendar fields | `CalendarYearMonthFromFields`, beside `CalendarDateFromFields` |
| `iso-parse.ts` | the goal TemporalYearMonthString. The check for an ambiguous time uses the same reader of DateSpecYearMonth |
| `iso-format.ts` | `TemporalYearMonthToString`, on the shared year padding and calendar annotation |
| `create.ts` | `CreateTemporalYearMonth` |
| `options.ts` | a unit group "year-month" of `GetDifferenceSettings`, for the disallowed units ~week~ and ~day~ |
| `duration-relative.ts` | the difference of two dates with rounding, moved out of `plain-date.ts`: both types use it |
| `abstract-ops.ts` | `IsPartialTemporalObject` rejects the new type |
| `plain-date.ts` | `toPlainYearMonth` |

Reused as they are: `prepareCalendarFields`, `mergeCalendarFields`, `calendarDateFromFields`, `calendarDateAdd`.

The difference of two months needs both as dates. The specification takes day 1 of each, so April of the year -271821,
whose first day is out of range, throws a RangeError in `add` and `subtract`, and in `since` and `until` unless both are
equal.

### Verification

- Node: every file of the directory, sloppy and strict.
- Node: random calls compared with `@js-temporal/polyfill` 0.5.1 (behaviour only; no code is taken from it).
- Prepared path: the library with one program in front, compared with its answer in Node.

### Acceptance

Correctness:

- Every file passes in Node, or is listed with its cause.
- Every difference from the polyfill is explained.
- The library compiles on the strict Prepared path with no abort body, and the program answers as in Node.

Quality:

- No operation exists twice, and no function is without a use.
- The class has the shape of `PlainDate`: same order of members, same helper pattern.
- No size grant.

## Result

Measured on 2026-12-22 on e016032f7d with this change. Node runs the library's source; only the last row is compiled.

| What | Result |
| --- | --- |
| PlainYearMonth files in Node, sloppy and strict | 503 of 509 |
| PlainDate files in Node | 633 of 652, before 625: `toPlainYearMonth` |
| 600,000 random calls against the polyfill, about 99,000 of them `since` and `until` | 38 differences, all in `add` and `subtract` at the limits |
| Program of `tests/issue-8535-temporal-plain-year-month.test.ts` on the Prepared path | no abort body, Node's answer |

The six failing files need `Temporal.PlainMonthDay` (five) or `Temporal.PlainDateTime.from` (one).

### Array iteration that a program can observe

`for (const name of names)` over a list of the library calls `Array.prototype[Symbol.iterator]`, which a program can
replace. Two test files check that a method does not iterate an array (`builtin-calendar-no-array-iteration.js` in `since`
and in `subtract`). The three such loops of the library count now.

### Where the polyfill differs

The random calls name no other calendar than iso8601 and leave out the first two points below. A string with a full date
and another calendar, such as `2024-02-29[u-ca=gregory]`, is a RangeError here: only iso8601 has arithmetic.

The js-temporal polyfill 0.5.1 has an older text of AddDurationToYearMonth, in three points:

- It accepts units below the month and drops what makes no month. Now they are a RangeError.
- For a negative duration it counts from the last day of the month, so `{ overflow: "reject" }` throws where the target
  month is shorter. Now the count starts at day 1.
- For the same reason the two differ at the limits. From September 275760, whose last day is out of range, the polyfill
  throws for every negative duration. A result in April -271821, whose first day is out of range, throws here.

### Review

A review with fresh context found one defect: `since` and `until` returned a zero duration for two values of one month
with different reference days, where rounding must throw for a window past the limits. The comparison now stands in the
two operations, as in the specification, and not in their shared helper. The helpers of both types have one shape.
