---
id: 8527
title: "Temporal library: Temporal.ZonedDateTime, and one place that creates objects"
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
related: [8341, 8373, 8375, 8504, 8516, 8520]
depends_on: [8375, 8504, 8516, 8520]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.ZonedDateTime, and one place that creates objects

Step of #8341 on top of #8520. It adds the methods of `Temporal.ZonedDateTime` and the option `relativeTo` with a time zone.
Time zones are fixed offsets and UTC with the names UTC, GMT, Etc/UTC and Etc/GMT. Any other name stays a RangeError, also
further names of UTC such as Zulu, Universal, Etc/UCT, Etc/Greenwich and GMT0: the library holds no time zone data without a
decision of the project lead. A calendar other than iso8601 is accepted and kept, but it has no arithmetic: the getters of
its date, `with`, and sums and differences with a date part throw a RangeError. As before, a program sees the library only
when the mechanism of #8373 exists, so no test262 file turns green by this issue.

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
| `iso-date-time.ts` (new) | a date with a time: the type and RoundISODateTime. #8594 moves the comparison, the check of the limits and the sum here, which stand in `duration-relative.ts` and `duration-round.ts` on this branch |
| `calendar-fields.ts` (grows) | the fields of a time, the offset and a required field; InterpretTemporalDateTimeFields |
| `options.ts` (grows) | the options `disambiguation`, `offset`, `timeZoneName` and `direction`, the unit group for a date with a time |
| `time-zone.ts` (grows) | TimeZoneEquals and InterpretISODateTimeOffset |
| `duration-relative.ts` (grows) | the start of a relative duration can have a time zone |
| `relative-to.ts` (grows) | the zoned form of `relativeTo` |
| `zoned-arithmetic.ts` (new) | AddZonedDateTime and the differences of two zoned date-times |
| `to-temporal-zoned-date-time.ts` (new) | ToTemporalZonedDateTime |
| `zoned-format.ts` (new) | TemporalZonedDateTimeToString |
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
- A difference with a date part passes its largest unit to TemporalDurationFromInternal, where the specification passes
  ~hour~ so that hours never become days. With a fixed offset the time part is always below a day, so both give the same.
- NudgeToZonedTime rounds the time once. The specification rounds it again after the day is full, which changes nothing
  when a day is a multiple of the increment.

A named zone with a history needs time zone data and changes all four points. That is a later issue, after a decision.

### Verification

- Node: the 901 files of ZonedDateTime and the files of the earlier types; random calls against the polyfill.
- Prepared path: a program with every method, and a value check.

### Acceptance

- Every ZonedDateTime file that fails in Node needs PlainDateTime, a month type or a named time zone, and is listed.
- The compiled programs give Node's answers, with no abort body in the library.
- No size grant. No operation exists twice.

## Results

### Node, not compiled

2026-12-22, on the branch of this issue. The library's source runs in Node with the test262 harness; the test262 runner was
not used, and the library was added by hand.

| Type | Files | Pass | What the others need |
| --- | --- | --- | --- |
| ZonedDateTime | 901 | 882 | 13 methods of PlainDateTime, 6 PlainMonthDay |
| Duration | 540 | 537 | PlainMonthDay |
| PlainDate | 652 | 628 | PlainDateTime, PlainYearMonth, PlainMonthDay |
| PlainTime | 493 | 492 | PlainDateTime and three more types |
| Instant | 465 | 465 | |

The `…-node.test.ts` file of each type checks the number of failures and their cause. The 19 of ZonedDateTime:

- 12 call `toZonedDateTime` of a PlainDateTime: `prototype/{dayOfYear,daysInMonth,daysInYear,inLeapYear,weekOfYear,with}/basic.js`,
  `prototype/{since,until}/argument-at-limits.js`, `prototype/subtract/overflow-subtracting-months-from-min-year.js`,
  `prototype/with/{incorrectly-spelled-properties-ignored,overflow-options,overflow-reject-throws}.js`.
- `compare/compares-exact-time-not-clock-time.js` calls `Temporal.PlainDateTime.compare`.
- For 6 the harness creates a PlainMonthDay: `calendar-temporal-object.js` in `compare`, `from`,
  `prototype/{equals,since,until,withCalendar}`.

**The 7 files that name a zone with an area and a city pass without zone data.** In six of them
(`argument-string-date-with-utc-offset.js`) the string has an offset and no time, which the grammar does not allow, so the
RangeError comes before a zone is looked up. `withPlainTime/argument-string-time-zone-annotation.js` takes a time from the
string; there only the form of the annotation is checked. Counter-check: with a failed lookup that throws another error type,
every count in the table is the same, so no file passes only because a zone is missing.

**Against the polyfill** (js-temporal 0.5.1), with random calls: there are three kinds of difference, Z with
`offset: "ignore"`, the end of the last day and the shifted window of #8520. In the first two this library follows the text of
ES2026 and the polyfill does not:

1. **Z with `offset: "ignore"`.** `Temporal.ZonedDateTime.from("2020-01-01T00:00Z[+01:00]", { offset: "ignore" })` is
   `2020-01-01T01:00:00+01:00[+01:00]` here. The polyfill drops the Z, reads the wall clock and answers `T00:00:00+01:00`.
   - Text: ToTemporalZonedDateTime sets the offset behaviour to "exact" when the string has a Z, before it looks at the
     option. InterpretISODateTimeOffset then never comes to "ignore".
   - test262: no file decides it. The answers differ only for a zone other than UTC, and with a trap on that path none of
     the ZonedDateTime, Duration, PlainDate, PlainTime and Instant files reached it. For `[UTC]`, where both answers are
     the same, `ZonedDateTime/from/argument-string-limits.js` does.
2. **The end of the last day.** A duration of 0 has no `total({ unit: "days" })` relative to
   `+275760-09-12T00:00:01+00:00[UTC]`: this library throws the RangeError. The polyfill answers 0, but it throws where the
   zone is an offset.
   - Text: ComputeNudgeWindow (day and larger) and NudgeToZonedTime (hour and smaller) call GetEpochNanosecondsFor for the
     end of the day. Its result must be a valid exact time (GetPossibleEpochNanoseconds, last step but one), also when the
     rounded value does not need it.
   - test262: `Duration/prototype/total/relativeto-date-limits.js` decides it for days. The polyfill fails that file. For
     hours, `Duration/prototype/round/next-day-out-of-range.js` asks for the same error at the last instant itself.

**Planted faults.** The review changed six places and no test noticed. The program of the issue test now asks for each of
them, and every fault changes an answer (Node, one fault at a time):

| Fault | Call that finds it |
| --- | --- |
| `with` takes the offset option "use" when none is given | `with({ offset: "+01:00" })` in GMT keeps the time |
| `relativeTo` accepts an offset that is not that of the zone | `{ …, offset: "+01:00", timeZone: "UTC" }` is a RangeError |
| `offset: "use"` drops the seconds of the offset | `from("2020-01-01T00:00+00:00:30[UTC]", { offset: "use" })` |
| `until` compares the zones after the times, or not at all | the same time in GMT and +01:00 with `largestUnit: "day"` |
| `until` reads the options before it compares the calendars | two calendars, and a Symbol as `largestUnit` |
| `daysInWeek` does not ask the calendar | the getter with the calendar gregory |

### Compiled on the Prepared path

- The program of `tests/issue-8527-temporal-zoned-date-time.test.ts` calls every method of the type. The test compiles it,
  compares the answers with Node and finds no abort body. The pre-push hook runs it.
- The push of this branch does not compile the programs of the other types. They ran at earlier heads, before the shared
  modules changed here: PlainTime at 7dea763bf9, Instant, Duration and PlainDate at b14d7f1365.
- No test262 file was compiled with the library. A value check of 153 calls exists and passes in Node; it was not compiled.

### Which shared modules each type pulls in

Asked for by the lead, so that a compiled image can later hold one type alone. Counted over the value imports of the 38
modules, on the branch of this issue.

| Type | Modules | Lines |
| --- | --- | --- |
| PlainDateTime (as a value only) | 16 | 1,480 |
| Instant | 21 | 2,270 |
| PlainTime | 22 | 2,304 |
| PlainDate | 25 | 2,966 |
| Duration | 30 | 3,328 |
| ZonedDateTime | 30 | 3,386 |

14 modules are in every row: `abstract-ops`, `create`, `iso-annotations`, `iso-calendar`, `iso-format`, `iso-parse`,
`iso-time-parse`, `mathematical`, `rounding`, `slots`, `text-cursor`, `time-duration`, `time-record`, `units`. The numbers do
not say that a type runs alone: a method that creates another type, such as `PlainTime.since` with its Duration, finds the
class in `constructors` when it runs, so the module of that type must be there.
