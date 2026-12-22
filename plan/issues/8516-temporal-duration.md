---
id: 8516
title: "Temporal library: Temporal.Duration without relativeTo"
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
related: [8341, 8373, 8374, 8375, 8504]
depends_on: [8375, 8504]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.Duration without relativeTo

Step T2 of #8341, on top of #8504. #8375 created `Temporal.Duration` with its constructor, `from` and the getters of the
components. This step adds the other methods: `compare`, `with`, `negated`, `abs`, `add`, `subtract`, `round`, `total`,
`toString`, `toJSON`, `toLocaleString`, `valueOf`, and the getters `sign` and `blank`. As before, a program sees the
library only when the mechanism of #8373 exists, so no test262 file turns green by this issue.

The option `relativeTo` of `compare`, `round` and `total` needs dates and comes with `Temporal.PlainDate` and
`Temporal.ZonedDateTime`. Until then a value for it throws an `Error`: neither a `TypeError` nor a `RangeError`, so no
test that expects one of these passes for the wrong reason.

## Implementation Plan

### Measurement

Text search over `test/built-ins/Temporal/Duration`, 2026-12-22: 350 of the 540 files name neither `relativeTo` nor a
Plain or Zoned type.

### Target structure

`duration-record.ts` held the record, its reading and the balancing. It is split by concern:

| Module | Concern |
| --- | --- |
| `duration-record.ts` | the record, reading and validity, and what follows from its signs |
| `duration-balance.ts` | TemporalDurationFromInternal: from an exact time to components |
| `duration-format.ts` | TemporalDurationToString |
| `duration-round.ts` | AddDurations, `compare`, `round`, `total` |
| `duration.ts` | the type |

Changed for a second user, not copied:

- `time-duration.ts`: a duration with 24-hour days, rounding to days, totals. CompareTimeDuration replaces
  CompareEpochNanoseconds, since an exact time has the same form.
- `options.ts`: "a string is the unit, anything else holds options" is one pair of functions for the three `round`
  methods and `total`.
- `duration-record.ts`: reading a property bag takes the components to fall back on, which are 0 for `from` and the
  receiver's for `with`. DefaultTemporalLargestUnit replaces the question whether there is a date part.
- `units.ts`: the length of a day.

### Exact results

- `total` is the Number nearest to the exact quotient. A quotient of rounded numbers is not always that. The quotient is
  extended bit by bit to 53 bits, and the rest then decides the only rounding.
- `round` to days takes increments up to 10^9 days, which are more nanoseconds than a Number holds. The rounding modes
  only ask on which side of one half the part of a day lies, so that is what is passed on.

### Verification

- Node: the 540 files; random calls against the polyfill; `total` against BigInt arithmetic.
- Prepared path: one program with every method, and a value check with 11 calls per operation.

### Acceptance

- Every file that fails in Node uses `relativeTo` or a type with a date. All 465 Instant files pass.
- The compiled programs give Node's answers, with no abort body in the library.
- No size grant. No operation exists twice.

## Results

2026-12-22, on the branch of this issue. In the first column the library's source runs in Node with the test262 harness. The
test262 runner was not used, and the library was added by hand.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 540 files of `built-ins/Temporal/Duration` | 378 | not run |
| the 465 files of `built-ins/Temporal/Instant` | 465 | not run |
| the program of the issue test, every method, 56 answers | equal to a literal | equal to Node, no abort body |

Random calls against the js-temporal polyfill 0.5.1, in Node, showed one kind of difference: rounding errors of the polyfill
at 5 × 10^10 days. The pre-push hook compiles the program. The planned value check was not run compiled.

Cost, one run on a loaded machine with the compiler of 7dea763bf9: the library up to this type, without a program, takes
22.5 s of compile CPU and 616,885 bytes. Up to PlainTime it takes 13.9 s and 532,004 bytes.

**Planted faults** (Node, one at a time), after the kinds that the review of #8527 found unnoticed there: another default for
`roundingMode`, a unit of the calendar accepted in `round` or `total`, equal durations compared before or after the other
checks, minutes accepted by `toString`. The test262 files or the program notice each but three. Two are new cases of the
program: `compare` reads its options before the durations, and `round` accepts an increment of a whole larger unit. The third
is equal durations compared before `relativeTo` is read, which #8520 covers together with the option.

## What the 162 remaining files need

Measured on 2026-12-22: each file ran in Node with the js-temporal polyfill 0.5.1, which recorded the types it uses and the
kind of `relativeTo` it passes. 13 of them fail with the polyfill, so their record can be incomplete. For the files listed
under PlainDate the text was searched for time zones too, which moved the three `order-of-operations` files.

| Next type | Files | Of these |
| --- | --- | --- |
| `Temporal.PlainDate` is enough | 84 | 56 create a PlainDate, the others pass a date as a string or an object |
| `Temporal.ZonedDateTime` too | 78 | 3 of them also PlainMonthDay and PlainYearMonth (`calendar-temporal-object`) |

So PlainDate comes first: its arithmetic (CalendarDateAdd, CalendarDateUntil, rounding relative to a date) is also what the
zoned form needs. One of its files, `total/relativeto-plaindatetime`, creates a PlainDateTime, which exists already. A text search for
names of the form `Area/City` finds none in the 540 files, so UTC and fixed offsets are enough here.

### PlainDate is enough

`compare/` (14): `basic`, `calendar-possibly-required`, `duration-out-of-range-added-to-relativeto`,
`relativeto-argument-propertybag-calendar-invalid-iso-string`,
`relativeto-argument-string-calendar-invalid-iso-string`, `relativeto-hour`, `relativeto-month`,
`relativeto-no-fractional-minutes-hours`, `relativeto-plaindate-add24hourdaystonormalizedtimeduration-out-of-range`,
`relativeto-propertybag-infinity-throws-rangeerror`, `relativeto-propertybag-invalid`, `relativeto-string-invalid`,
`relativeto-year`, `year-zero`

`prototype/round/` (50): `balances-days-up-to-both-years-and-months`, `balances-up-to-next-unit-after-rounding`,
`balances-up-to-weeks`, `bubble-time-unit`, `calendar-possibly-required`,
`does-not-balance-up-to-weeks-if-largest-unit-is-larger-than-weeks`, `durations-do-not-balance-beyond-largest-unit`,
`end-of-month-round-up`, `exact-multiple-of-larger-unit-plaindate`, `february-leap-year`, `half-expand-is-default`,
`invalid-increments`, `largestunit-correct-rebalancing`, `largestunit-plurals-accepted`,
`largestunit-smallestunit-default`, `largestunit-smallestunit-mismatch`,
`relativeto-argument-propertybag-calendar-invalid-iso-string`,
`relativeto-argument-string-calendar-invalid-iso-string`,
`relativeto-balances-down-differently-depending-on-relative-date`,
`relativeto-balances-up-differently-depending-on-relative-date`, `relativeto-casts-relative-date-to-plain-date`,
`relativeto-days-24-hours-relative-to-plain-date`, `relativeto-duration-out-of-range-added-to-relative-date`,
`relativeto-ignores-incorrect-properties`, `relativeto-infinity-throws-rangeerror`,
`relativeto-no-fractional-minutes-hours`, `relativeto-plaindate-large-time-component-out-of-range`,
`relativeto-propertybag-no-time-units`, `relativeto-required-properties`, `relativeto-rounding-date`,
`relativeto-rounding-near-minimum-date`, `relativeto-string-invalid`,
`round-and-balance-calendar-units-with-increment-disallowed`, `round-cross-unit-boundary`, `rounding-window`,
`roundingincrement-non-integer`, `roundingincrement-out-of-range`, `roundingmode-ceil`, `roundingmode-expand`,
`roundingmode-floor`, `roundingmode-halfCeil`, `roundingmode-halfEven`, `roundingmode-halfExpand`,
`roundingmode-halfFloor`, `roundingmode-halfTrunc`, `roundingmode-trunc`, `singular-units`,
`smallestunit-plurals-accepted`, `valid-increments`, `year-zero`

`prototype/total/` (20): `balances-days-up-to-both-years-and-months`, `calendar-possibly-required`,
`incorrect-properties-ignored`, `precision-exact-mathematical-values-5`,
`relativeto-argument-propertybag-calendar-invalid-iso-string`,
`relativeto-argument-string-calendar-invalid-iso-string`, `relativeto-calendar-units-depend-on-relative-date`,
`relativeto-duration-out-of-range-added-to-relative-date`, `relativeto-infinity-throws-rangeerror`,
`relativeto-must-have-required-properties`, `relativeto-no-fractional-minutes-hours`,
`relativeto-plaindate-add24hourdaystonormalizedtimeduration-out-of-range`,
`relativeto-plaindate-large-time-component-out-of-range`, `relativeto-plaindatetime`,
`relativeto-propertybag-no-time-units`, `relativeto-string-invalid`, `relativeto-unit-weeks-balances-hours-into-days`,
`rounding-window`, `throws-if-date-time-invalid-with-plaindate-relative`, `year-zero`

### ZonedDateTime too

`compare/` (17): `blank-duration`, `calendar-temporal-object`, `exhaustive`, `order-of-operations`,
`relativeto-propertybag-invalid-offset-string`, `relativeto-propertybag-optional-properties`,
`relativeto-propertybag-timezone-string`, `relativeto-propertybag-timezone-string-datetime`,
`relativeto-propertybag-timezone-string-leap-second`, `relativeto-propertybag-timezone-string-year-zero`,
`relativeto-propertybag-timezone-wrong-type`, `relativeto-string`, `relativeto-string-limits`,
`relativeto-string-wrong-offset`, `relativeto-sub-minute-offset`,
`relativeto-zoneddatetime-negative-epochnanoseconds`, `throws-when-target-zoned-date-time-outside-valid-limits`

`prototype/round/` (33): `blank-duration`, `calendar-temporal-object`,
`case-where-relativeto-affects-rounding-mode-half-even`, `exact-multiple-of-larger-unit-zoned`,
`next-day-out-of-range`, `order-of-operations`, `relativeto-date-limits`,
`relativeto-days-24-hours-relative-to-zoned-date-time`, `relativeto-largestunit-smallestunit-combinations`,
`relativeto-leap-second`, `relativeto-propertybag-calendar-wrong-type`,
`relativeto-propertybag-invalid-offset-string`, `relativeto-propertybag-optional-properties`,
`relativeto-propertybag-timezone-string`, `relativeto-propertybag-timezone-string-datetime`,
`relativeto-propertybag-timezone-string-leap-second`, `relativeto-propertybag-timezone-string-year-zero`,
`relativeto-propertybag-timezone-wrong-type`, `relativeto-string`, `relativeto-string-limits`,
`relativeto-string-wrong-offset`, `relativeto-sub-minute-offset`, `relativeto-wrong-type`,
`relativeto-zoneddatetime-large-time-component-out-of-range`, `relativeto-zoneddatetime-negative-epochnanoseconds`,
`relativeto-zoneddatetime-slots`, `rounding-increment-relativeto`, `rounding-increments`, `rounding-is-noop`,
`roundingincrement-days-large`, `throws-on-wrong-offset-for-zoned-date-time-relative-to`,
`total-duration-nanoseconds-too-large-with-zoned-datetime`, `zero-duration`

`prototype/total/` (28): `blank-duration`, `calendar-temporal-object`, `no-dst-day-length`, `order-of-operations`,
`relativeto-date-limits`, `relativeto-leap-second`, `relativeto-propertybag-calendar-wrong-type`,
`relativeto-propertybag-invalid-offset-string`, `relativeto-propertybag-optional-properties`,
`relativeto-propertybag-timezone-string`, `relativeto-propertybag-timezone-string-datetime`,
`relativeto-propertybag-timezone-string-leap-second`, `relativeto-propertybag-timezone-string-year-zero`,
`relativeto-propertybag-timezone-wrong-type`, `relativeto-string`, `relativeto-string-limits`,
`relativeto-string-wrong-offset`, `relativeto-sub-minute-offset`, `relativeto-total-of-each-unit`,
`relativeto-wrong-type`, `relativeto-zoneddatetime-large-time-component-out-of-range`,
`relativeto-zoneddatetime-negative-epochnanoseconds`, `relativeto-zoneddatetime-with-fractional-days`,
`throws-if-date-time-invalid-with-zoneddatetime-relative`, `throws-if-target-nanoseconds-outside-valid-limits`,
`throws-on-wrong-offset-for-zoneddatetime-relativeto`, `unit-plurals-accepted`, `zero-duration`
