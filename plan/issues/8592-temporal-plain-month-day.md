---
id: 8592
title: "Temporal library: Temporal.PlainMonthDay"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8341, 8375, 8520, 8527, 8535]
assignee: "ttraenkler/session-h"
---

# Temporal library: Temporal.PlainMonthDay

Second half of step T4 of #8341, on top of #8535. It turns no test262 file green by itself: a program sees the library
only when #8373 exists.

## Implementation Plan

### What the test files need

`test/built-ins/Temporal/PlainMonthDay` has 199 files (counted 2026-12-22). In the other directories, 5 files of
PlainYearMonth, 13 of PlainDate and 3 of Duration fail in Node for want of this type (run of `failingTemporalFiles` on the head of
#8535, by error text and name).

### Target structure

| Module | Change |
| --- | --- |
| `plain-month-day.ts` | new: the class |
| `to-partial-date.ts` | new: the steps that `ToTemporalMonthDay` and `ToTemporalYearMonth` share |
| `calendar-fields.ts` | `CalendarMonthDayFromFields`, on the same `calendarDateToISO` as the other two |
| `iso-parse.ts` | the goal TemporalMonthDayString. The two forms without a full date share the reading of the annotations |
| `iso-format.ts` | `TemporalMonthDayToString`, beside the one for a year and month, with the same rule for the full date |
| `create.ts`, `slots.ts`, `calendar-id.ts`, `abstract-ops.ts` | one entry each for the new type |
| `plain-date.ts` | `toPlainMonthDay` |

The type has no arithmetic. Its year is 1972 unless the constructor was given another one. A year in a property bag only
decides whether the day exists; it is not kept and has no limits.

### Verification

As in #8535: the test files in Node, random calls against `@js-temporal/polyfill` 0.5.1, and one program with every method
on the Prepared path.

### Acceptance

- Every file passes in Node, or is listed with its cause. Every difference from the polyfill is explained.
- The program compiles with no abort body and answers as in Node.
- No operation exists twice, no function is without a use, the class has the shape of its siblings, no size grant.

## Result

Measured on 2026-12-22 on the head of #8535 with this change. Node runs the library's source; only the last row is
compiled.

| What | Result |
| --- | --- |
| PlainMonthDay files in Node, sloppy and strict | 198 of 199 |
| PlainYearMonth files in Node | 508 of 509, before 503 |
| PlainDate files in Node | 646 of 652, before 633 |
| Duration files in Node | 481 of 540, before 478 |
| 300,000 random calls against the polyfill | 83 differences, all with the cause below |
| Program of `tests/issue-8592-temporal-plain-month-day.test.ts` on the Prepared path | no abort body, Node's answer |

The failing file of PlainMonthDay, and that of PlainYearMonth, calls `Temporal.PlainDateTime.from`.

### Where the polyfill differs

The js-temporal polyfill 0.5.1 accepts a string with a day that its month never has, such as `02-30` or `04-31`, and
takes the last day of the month. The specification makes it a syntax error (IsValidMonthDay), so it is a RangeError here.

It also has arithmetic in the calendar gregory, where `with` is a RangeError here.

### Review

A review with fresh context found a wrong expectation in the test program (`with` in the calendar gregory), a copy of the
conversion of PlainYearMonth, which is now shared, a needless condition in the reader of a time, and wrong counts in the
plan. It found no error in the behaviour of the library.
