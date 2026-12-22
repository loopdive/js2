---
id: 8527
title: "Temporal library: Temporal.ZonedDateTime, and one place that creates objects"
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
related: [8341, 8373, 8375, 8504, 8516, 8520]
depends_on: [8375, 8504, 8516, 8520]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.ZonedDateTime, and one place that creates objects

Step of #8341 on top of #8520. It adds the methods of `Temporal.ZonedDateTime` and the option `relativeTo` with a time zone.
Time zones are UTC with its aliases and fixed offsets. Any other named zone stays a RangeError: the library holds no time
zone data without a decision of the project lead. As before, a program sees the library only when the mechanism of #8373
exists, so no test262 file turns green by this issue.

The first commits are shared work that PlainDateTime, PlainYearMonth and PlainMonthDay build on. They stand alone.

## Implementation Plan

### Measurement

`test/built-ins/Temporal/ZonedDateTime` has 901 files, of which 605 contain a BigInt literal, 51 name PlainDateTime and 7 a
zone with an area and a city (text search, 2026-12-22). Of the 90 files of PlainDate, Duration and PlainTime that fail in
Node at #8520, 60 wait for this type alone.

### Target structure

| Module | Concern |
| --- | --- |
| `create.ts` (new) | the creation of an object of every type, and the record of the constructors |
| `to-temporal-time.ts` (split from `plain-time.ts`) | ToTemporalTime |
| `iso-date-time.ts` (new) | a date with a time: the limits, the balance after rounding, the comparison |
| `options.ts` (grows) | the options `disambiguation`, `offset` and `timeZoneName`, the unit group for a date with a time |
| `time-zone.ts` (grows) | TimeZoneEquals and InterpretISODateTimeOffset |
| `duration-relative.ts` (grows) | the start of a relative duration can have a time zone |
| `relative-to.ts` (grows) | the zoned form of `relativeTo` |
| `zoned-arithmetic.ts` (new) | AddZonedDateTime and the differences of two zoned date-times |
| `zoned-date-time.ts` | the type |

**One place that creates objects.** The types convert into each other in circles: a PlainDate makes a ZonedDateTime, which
makes a PlainDate. The Prepared path refuses a class that is read before its definition (#7842), also inside a method. So
far each `createTemporal…` stood beside its class and took the class as a parameter, which works only in one direction.
`create.ts` has a record `constructors`. The module of each type enters its class there, and the creating functions read it
when they run. #8341 planned this record. It also removes the imports between the types: `plain-time.ts` no longer pulls in
`duration.ts`.

### Decisions

- With a fixed offset every wall-clock time occurs exactly once. So `disambiguation` is read and checked and has no other
  effect, a day has 24 hours, and there is no transition to find.
- `getTimeZoneTransition` returns null after the check of its argument, for the same reason.

### Verification

- Node: the 901 files of ZonedDateTime and the files of the earlier types; random calls against the polyfill.
- Prepared path: a program with every method, and a value check.

### Acceptance

- Every ZonedDateTime file that fails in Node needs PlainDateTime, a month type or a named time zone, and is listed.
- The compiled programs give Node's answers, with no abort body in the library.
- No size grant. No operation exists twice.
