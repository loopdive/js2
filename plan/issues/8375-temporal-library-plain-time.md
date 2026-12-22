---
id: 8375
title: "Temporal library: the shared modules and Temporal.PlainTime"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8341, 8372, 8373, 8374, 8376, 8329, 8337, 8383]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: the shared modules and Temporal.PlainTime

Steps F3 and T1 of #8341. About 4,600 ES2026 test262 files depend on `Temporal`. This issue writes the first part of the
library that will provide it: the modules every Temporal type shares, and the first type.

It turns no test262 file green by itself. A program sees the library only when the mechanism of #8373 exists. The plan of
#8341 put this step after the image gate of #8374. The project lead's session moved it forward on 2026-12-22, because that
gate needs the size and the speed of a real library.

## Implementation Plan

### What the test files need

Count over the 493 files of `test/built-ins/Temporal/PlainTime`, 2026-12-22, by regular expression:

- `Temporal.Duration` (constructor, `from`, ten getters) in every `add`, `subtract`, `since` and `until` file that checks
  a value: the result of `since` and `until` is a `Duration`.
- `new Temporal.PlainDateTime(...)` in 3 files and `new Temporal.ZonedDateTime(...)` in 11: `ToTemporalTime` reads their
  internal slots.
- `from` of PlainDate, PlainDateTime, PlainYearMonth, PlainMonthDay and ZonedDateTime in one file,
  `prototype/with/plaintimelike-invalid.js`.

So three sibling types exist here as far as PlainTime needs them and no further:

| Module | Content now | Completed by |
| --- | --- | --- |
| `duration.ts` | constructor, `from`, the ten getters | T2 |
| `plain-date-time.ts` | constructor | T5 |
| `zoned-date-time.ts` | constructor | T7 |

Three files of the 493 stay out of reach of this step:

- `prototype/with/plaintimelike-invalid.js` calls `from` of five other types (T3 to T7).
- `prototype/round/smallestunit-plurals-accepted.js` and `prototype/toString/smallestunit-plurals-accepted.js` evaluate
  `instanceof Temporal.Instant` in the harness (T6). PlainTime itself never reads an Instant.

### Target structure

`src/stdlib/temporal/`, ordinary TypeScript with erasable types only, no import from the compiler. The order is the link
order: a module uses only modules above it.

| Module | Concern |
| --- | --- |
| `slots.ts` | one `WeakMap` per type: brand and internal slots |
| `mathematical.ts` | abs, floor, truncate and modulo of the specification |
| `abstract-ops.ts` | conversions of a language value, `IsPartialTemporalObject` |
| `units.ts` | the table of Temporal units |
| `rounding.ts` | the nine rounding modes, `RoundNumberToIncrement` |
| `iso-format.ts` | the ToString family |
| `options.ts` | option reading, in specification order |
| `time-duration.ts` | time durations as (seconds, nanoseconds within the second) |
| `duration-record.ts` | the ten components of a duration: reading, checking and balancing them |
| `time-record.ts` | wall-clock times: validity, balancing, comparison, rounding |
| `iso-calendar.ts` | ISO 8601 date arithmetic |
| `text-cursor.ts` | the reading position of the two parsers |
| `iso-parse.ts` | ISO 8601 / RFC 9557 strings, without RegExp |
| `duration-parse.ts` | ISO 8601 duration strings, without RegExp |
| `calendar-id.ts` | the calendar identifiers |
| `epoch.ts` | epoch nanoseconds as two numbers, the BigInt boundary |
| `time-zone.ts` | `UTC` and fixed offsets |
| `duration.ts`, `plain-date-time.ts`, `zoned-date-time.ts`, `plain-time.ts` | one type each |
| `index.ts` | the namespace object |

Six modules are not in the plan of #8341: `units.ts` (several modules read the table), `mathematical.ts` (see "Forms the
Prepared path refuses"), `time-record.ts` and `duration-record.ts` (PlainDateTime and Duration use the same operations),
`text-cursor.ts` and `duration-parse.ts` (the parser split by concern).

### How it is written

- Against the specification text, one function per operation, named after it, in its step order. The polyfill
  (`@js-temporal/polyfill` 0.5.1) is a reference for behaviour. No code is taken from it.
- No type annotation carries meaning at run time: the linked form is JavaScript.
- A specification parameter that has one value for PlainTime is left out, unless the operation's body acts on it. The type
  step that needs the second value adds it.
- Exactness: a time duration has up to 2^53 seconds, so its nanoseconds do not fit one number. Every sum and remainder is
  arranged so that each step is exact.

### Verification

- Node: a runner evaluates each of the 493 files with the harness against the linked library, sloppy and strict.
- Prepared path: the linked library with a small consumer compiles with no abort body, after each module. Then the same
  493 files are compiled with the library in front.
- `tests/issue-8375-temporal-plain-time.test.ts` keeps a sample of both.

### Acceptance

Correctness:

- All 493 files but the three named above pass in Node.
- The linked library compiles on the strict Prepared path with zero abort bodies.
- Every file that does not pass on the Prepared path is listed with its cause.

Quality:

- No module imports the compiler. No operation exists twice. No function without a use in PlainTime or its tests.
- No size grant.

## Forms the Prepared path refuses

Found on 474d83a909, the head of #8337 this branch is based on, on 2026-12-22. The library avoids each of them. "Open
fix" names a pull request that was not merged on that day. "Refused" means a compile error or a function body that aborts.

| Form | What happens | What the library does | Open fix |
| --- | --- | --- | --- |
| `a ?? b` with a dynamic `a` | refused | `valueOr(a, b)` in `abstract-ops.ts` | PR 8478 |
| `Math.abs`, `floor`, `trunc` of a value from a computed read, `Math.abs(o[k])` | refused | `mathematical.ts` | PR 8454 |
| BigInt literals, arithmetic, comparison, `Number(bigint)` | refused | `epoch.ts` splits the decimal text of the BigInt | PRs 8378, 8408 |
| `BigInt.asIntN` | refused | not used, see "Known limits" | none |
| a hoisted function that reads a class of the script | refused (#7842) | the class is a parameter, as `newTarget` in the specification | none |
| a `const` function called from another function | throws a ReferenceError at run time | hoisted functions only | PR 8427 |
| object spread in a function | refused | the fields are written out | none |
| `Object.create(null)` that is then written to or returned | refused | `Object.create(null, descriptors)` | PR 8488 |
| a function that returns a string literal or a number literal, `"auto" \| 1` | refused | numeric constants for `auto` and `minute` | none |

The repros in a throwaway tree with PRs 8478, 8378, 8408, 8454 and 8427 show that the first three and the `const`
function work there. `mathematical.ts` keeps only `modulo` when PR 8454 lands, and `epoch.ts` can use BigInt arithmetic
when the BigInt pull requests land. PR 8488 was not tried.

## Known limits

- `epoch.ts`, `toBigInt`: an object that converts to a Number is accepted as epoch nanoseconds. The specification throws
  a TypeError. The check needs `BigInt.asIntN`.
- `Object.prototype.toString.call(value)` traps on an object with `Symbol.toStringTag` (#8376).
- In the linked form every helper is a name of the script. The mechanism of #8373 has to give the library its own scope.
