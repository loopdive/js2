---
id: 8535
title: "Temporal library: Temporal.PlainYearMonth"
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
| `abstract-ops.ts` | `IsPartialTemporalObject` rejects the new type |
| `plain-date.ts` | `toPlainYearMonth` |

Reused as they are: `prepareCalendarFields`, `calendarMergeFields`, `calendarDateFromFields`, `calendarDateAdd`,
`calendarDateUntil`, `getDifferenceSettings`, the rounding of relative durations.

The difference of two months needs both as dates. The specification takes day 1 of each, so April of the year -271821,
whose first day is out of range, throws a RangeError in `add`, `subtract`, `since` and `until`.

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
