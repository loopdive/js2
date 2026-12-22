---
id: 8516
title: "Temporal library: Temporal.Duration without relativeTo"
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
