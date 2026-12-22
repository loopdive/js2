---
id: 8504
title: "Temporal library: Temporal.Instant"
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
related: [8341, 8373, 8374, 8375]
depends_on: [8375]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.Instant

Step T6 of #8341. It adds the second type to `src/stdlib/temporal/`, on top of #8375. As there, no test262 file turns
green by this issue: a program sees the library only when the mechanism of #8373 exists.

## Implementation Plan

### Why this type next

Count over `test/built-ins/Temporal`, 2026-12-22, by text search: of the 465 Instant files, 447 name no
`toZonedDateTimeISO`, and Instant needs no calendar. Two PlainTime files wait for `Temporal.Instant` too. Of the 540
Duration files, about 352 name neither `relativeTo` nor a Plain or Zoned type.

321 of the 465 files contain a BigInt literal. Compiled, those depend on the BigInt work on the Prepared path. The census
of #8341 counts 127 files that pass without BigInt.

### Target structure

New modules:

| Module | Concern |
| --- | --- |
| `instant.ts` | the type |
| `iso-time-parse.ts` | `Time` and `UTCOffset`, taken out of `iso-parse.ts` |
| `iso-annotations.ts` | time zone identifiers and annotations, taken out of `iso-parse.ts` |

`iso-parse.ts` keeps ParseISODateTime. It now answers a Parse Record (date, time, offset, annotations), and each goal is a
function on that record. PlainTime uses the same record.

Changed modules:

- `epoch.ts`: the operations on exact times. An exact time stays a pair of seconds and nanoseconds. BigInt occurs only
  where the language asks for one, and is joined from decimal text.
- `iso-calendar.ts`: the inverse of ISODateToEpochDays.
- `iso-format.ts`: ISODateTimeToString.
- `time-zone.ts`: ToTemporalTimeZoneIdentifier, and GetISODateTimeFor in place of its time half.
- `duration-record.ts`: a component of a balanced duration is now the nearest Number also beyond 2^53. PlainTime never got
  there.
- `options.ts`: the default largest unit and `inclusive` become parameters, since Instant has other values.
- `zoned-date-time.ts`: CreateTemporalZonedDateTime and the getters `calendarId`, `timeZoneId` and `epochNanoseconds`, as
  far as the files of `toZonedDateTimeISO` read them.

### Out of reach of this step

Six files need methods of Duration that come with T2: `since/` and `until/` each with `add-subtract.js` (`negated`),
`argument-zoneddatetime.js` (`total`) and `float64-representable-integer.js` (`toString`).

### Verification

- Node: the 465 files; random calls against the polyfill; exact results against BigInt arithmetic.
- Prepared path: one program with ten calls per operation gives Node's answers.

### Acceptance

- All 465 files but the six above pass in Node, and the two PlainTime files too.
- The value check has no difference between Node and the compiled program.
- No abort body in the library. No size grant. No operation exists twice.

## Built-ins that the Prepared path lacks

An addition to the table "Forms the Prepared path refuses" of #8375. Found on 7fc6ff9a0c on 2026-12-22.

| Form | What happens | What the library does | To remove when |
| --- | --- | --- | --- |
| `Math.sign(x)` | the call traps at run time | `sign` in `mathematical.ts` | `Math.sign` can be called on the Prepared path |
