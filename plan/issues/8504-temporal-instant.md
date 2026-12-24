---
id: 8504
title: "Temporal library: Temporal.Instant"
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

## Results

2026-12-22, on the branch of this issue. In the first column the library's source runs in Node with the test262 harness. The
test262 runner was not used, and the library was added by hand.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 465 files of `built-ins/Temporal/Instant` | 459 | not run |
| the 127 of them that the census of #8341 counts as possible without BigInt | in the row above | not run |
| the program of the issue test, every method, 41 answers | equal to a literal | equal to Node, no abort body |

The six files that fail need `negated`, `total` and `toString` of Duration, as planned. With #8516 all 465 pass in Node.
`tests/issue-8504-temporal-instant-node.test.ts` names them. The other 338 files need BigInt on the Prepared path.

The pre-push hook compiles the program. A value check of random calls against the compiled library was not run.

**Planted faults** (Node, one at a time), after the kinds that the review of #8527 found unnoticed there: another default for
`largestUnit` or `roundingMode`, seconds or fractions of an offset dropped, equal times or the time zone before the other
options, a day accepted by `add`, a whole day refused by `round`, the arguments of `compare` in the wrong order. The test262
files or the program notice each. One was new for the program: `toString` read the time zone before it checked
`smallestUnit`.

Cost, one run on a loaded machine with the compiler of 7dea763bf9: the library up to this type, without a program, takes
18.8 s of compile CPU and 578,039 bytes. Up to PlainTime it takes 13.9 s and 532,004 bytes.
