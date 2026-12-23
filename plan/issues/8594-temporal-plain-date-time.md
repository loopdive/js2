---
id: 8594
title: "Temporal library: Temporal.PlainDateTime"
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
related: [8341, 8375, 8516, 8520, 8527, 8535, 8592]
assignee: "ttraenkler/session-h"
---

# Temporal library: Temporal.PlainDateTime

The PlainDateTime step of #8341, on top of #8592. The type exists with its slots and the getters of its fields; this
issue adds everything else. It turns no test262 file green by itself: a program sees the library only when #8373 exists.

## Implementation Plan

### What the test files need

`test/built-ins/Temporal/PlainDateTime` has 773 files. On the head of #8592, 114 of them pass in Node (run of
`failingTemporalFiles`, 2026-12-22). One file each of PlainMonthDay and PlainYearMonth and up to six of PlainDate wait
for this type.

### Target structure

| Module | Change |
| --- | --- |
| `plain-date-time.ts` | the static methods, the remaining getters, the methods, `ToTemporalDateTime`, `DifferenceTemporalPlainDateTime` |
| `iso-date-time.ts` | the operations on a date with a time: `CompareISODateTime`, the check of the limits, the sum with a duration, and the slots of an object as a date with a time, which `plain-date.ts` reads in the same way |
| `duration-relative.ts` | gives its private comparison and its private check of the limits to `iso-date-time.ts` |
| `duration-round.ts` | `addToMidnight` becomes a call of the shared sum: today it holds a copy of the steps |
| `time-record.ts` | `AddTime` as nanoseconds, so that the sum can carry the whole days |
| `to-temporal-time.ts` | `ToTimeRecordOrMidnight`, which `plain-date.ts` has twice in its place |
| `calendar-fields.ts` | the list of the field names of a date with a time |
| `iso-format.ts` | `ISODateTimeToString` with the calendar annotation |
| `options.ts` | `GetTemporalDisambiguationOption`, only as a check |

Reused as they are: `interpretTemporalDateTimeFields`, `mergeCalendarFields`, `getDateTimeRoundSettings`,
`roundISODateTime`, `differencePlainDateTimeWithRounding`, `temporalDurationFromInternal`.

`disambiguation` is read and validated, but no zone of the library has a time that occurs twice or never, so its value
changes nothing.

### Verification

As in #8535: the test files in Node, random calls against `@js-temporal/polyfill` 0.5.1, and one program with every method
on the Prepared path.

### Acceptance

- Every file passes in Node, or is listed with its cause. Every difference from the polyfill is explained.
- The program compiles with no abort body and answers as in Node.
- No operation exists twice, no function is without a use, the class has the shape of its siblings, no size grant.

## Result

Measured on 2026-12-22 on the head of #8592 (db21c1d6) with this change. Node runs the library's source; only the last
row is compiled.

| What | Result |
| --- | --- |
| PlainDateTime files in Node, sloppy and strict | 772 of 773, before 114 |
| PlainDate files in Node | 647 of 652, before 646 |
| 220,000 random calls against the polyfill, `toZonedDateTime` by its exact time | no difference, but see below |
| 150,000 random calls of `round`, `total` and `compare` of Duration, before and after | no difference |
| Programs of the PlainDateTime and the PlainDate test on the Prepared path | no abort body, Node's answers |

The failing file of PlainDateTime calls `Temporal.ZonedDateTime.from`. So does the last failing file of PlainTime,
PlainYearMonth and PlainMonthDay. The five of PlainDate need methods of ZonedDateTime.

### Where the polyfill differs

`since` and `until` with a `smallestUnit` of months or years, from a day that the last month lacks: 2024-01-31 until
2024-02-29T12:00 in months is `P1M` here and `PT0S` in the polyfill. #8520 explains the cause for PlainDate. The random
calls hit it too rarely to show it; calls weighted to the ends of months do.

### Review

A review with fresh context found no wrong behaviour. It found this unexplained difference, a parameter that repeated
what its record holds, and a conversion in two functions; all are fixed. `ToTemporalDate` and `ToTemporalDateTime` keep
their own steps: unlike the two partial dates, they differ in what a string and an object with slots give, and a shared
form would need a function for each of these steps.

### Landing order on the Prepared path

A Temporal test file that is compiled with the library from source needs, on top of main:

| Order | Pull request | Gives |
| --- | --- | --- |
| 1 | 8397, 8408, 8431 | BigInt literals and operators |
| 2 | 8634, then 8471 with the branch `claude/ir-8433-one-storage-rule` | one rule for what a binding stores |
| 3 | 8469, then #8656 | operators over operands the checker does not type, `BigInt(v)` of any value |
| 4 | 8502, then 8513 | a local a closure shares, the loop's `let` per iteration |
| 5 | 8520, 8525, 8484, 8536 | `splice`, `Math` calls beside a read with an unknown key, spread in `new`, shared built-in functions |
| 6 | 8617 | `Object.getOwnPropertyDescriptors` |
| 7 | 8514 | `Object.entries`, which 16 of the test files call |

8502 waits for 8471, and Session C lands it with 8469. Which file needs which row was not measured one by one: the tree
holds all of them.

### Sample on the Prepared path

103 files drawn at random from the 4,603 of `built-ins/Temporal`, each compiled together with the library and run, on
2026-12-23. All on one local tree (7e5c6f0b): main aac49bcc57 with 8397, 8408 (ebad860c8a), 8431 (e6f9c89dba), 8469
(7d3f9bee53), #8656, 8520 (4f97101982), 8525 (6a77766a30), 8513 with 8502 (2e6fe24961), 8518 (c5905b7f2c), 8484
(622809b89f), the storage rule (e0365962df), 8536 (939db2a168) and 8617 (460d47375d), and the library of
`claude/ir-8594-temporal-merged` (bb465abf). The tree is not published.

| Type | Passes compiled |
| --- | --- |
| Duration | 12 of 12 |
| Instant | 11 of 11 |
| Now | 1 of 1 |
| PlainDate | 15 of 15 |
| PlainDateTime | 17 of 17 |
| PlainMonthDay | 4 of 4 |
| PlainTime | 11 of 11 |
| PlainYearMonth | 12 of 12 |
| ZonedDateTime | 20 of 20 |

The strict rerun exists for three of the files; all three pass. The test262 runner was not used: a script puts the library
in front of each file.

A second set, 111 other files, ran on the same tree on the same day (primary runs only). 102 are drawn at random; 9 more
were drawn at random by type from the files that include `temporalHelpers.js`, which the first 102 held too few of.

| Type | Passes compiled | Of these with the helper |
| --- | --- | --- |
| Duration | 13 of 13 | 4 |
| Instant | 10 of 10 | 3 |
| Now | 2 of 2 | 0 |
| PlainDate | 17 of 17 | 6 |
| PlainDateTime | 18 of 19 | 7 |
| PlainMonthDay | 5 of 5 | 1 |
| PlainTime | 13 of 13 | 5 |
| PlainYearMonth | 12 of 12 | 4 |
| ZonedDateTime | 20 of 20 | 5 |
| **All** | **110 of 111** | **35** |

The one failure, `PlainDateTime/prototype/until/roundingincrement-does-not-divide.js`, traps at `Object.entries`. It
passes on the same tree with 8514 (5d9c394c11).

What one file costs to compile together with the library and run, on this set:

| | Files | CPU seconds, median (range) | Peak memory in MB, median (range) | Module in MB, median |
| --- | --- | --- | --- | --- |
| Without the helper | 76 | 42 (35 to 55) | 1,412 (1,221 to 2,098) | 1.0 |
| With the helper | 35 | 242 (191 to 281) | 6,371 (6,110 to 6,669) | 6.3 |

About nine tenths of the CPU time with the helper is compiling (median 218 s).

## Compiled sample of all types

Measured on 2026-12-22. The first number for Temporal's test262 files on the Prepared path, standalone, with the library
from source in front of each file. **90 of 103 files pass. The other 13 hit gaps of the compiler, none a fault of the
library.** It is a sample, not a run of the 4,603 files.

- **Files:** every `.js` file below `test262/test/built-ins/Temporal`, sorted by JavaScript's plain `sort()` of the paths,
  then index 0, 45, 90, and so on. The variant is the sloppy one.
- **Library:** 8c0ccaf2. The later merges into this branch do not change an answer that test262 asks for.
- **Compiler:** main 4e2734d5 with the open PRs 8518, 8548, 8484 and 8397, merged locally. The compiler of this branch is
  older and refuses `temporalHelpers.js`.
- **Program:** one script of library, harness, helper files and test. `Temporal` is a `const` there, not a property of the
  global object. The limit for one file is 600 s, not the runner's.

| Files | Pass | Gap | CPU seconds of a pass | Peak memory |
| --- | --- | --- | --- | --- |
| 71 without `temporalHelpers.js` | 63 | 8 | about 40 | 2.0 GB |
| 32 with it | 27 | 5 | 277 to 411 | 10.6 GB |

From source the files with the helpers are too slow for the runner; #8374 links them against a compiled library.

| Gap | Files | Smallest program | State |
| --- | --- | --- | --- |
| Arithmetic of BigInt | 5 | `if (-3n !== 0n - 3n) throw 1;` | PR 8469: 4 of the 5 files pass on it, the fifth was not run |
| `splice` called on a dynamic array | 3 | `const a = []; function log(l) { l.push("a"); } log(a); a.splice(0);` | PR 8520: all 3 files pass with it |
| A built-in function beside a computed read | 1 | `function r(b, n) { return b[n]; } r({ a: 1 }, "a"); Math.abs(-1.5); var f = function () {}; f();` | PR 8525: this program passes, the file was not run on it |
| `Object.getOwnPropertyDescriptors` | 1 | `Object.getOwnPropertyDescriptors({ a: 1 }).a.value;` | open |
| `BigInt(v)` of a symbol | 1 | `function f(v) { return BigInt(v); } f([Symbol(), "1"][0]);` | open |
| Top-level `let` with a string, then an object | 1 | `let arg = "a"; arg = { year: 1 };` | PR 8547: the file passes on it |
| Closure over a reassigned `let` in a loop or function | 1 | `for (const s of ["a"]) { let arg = s; const f = () => arg; arg = "T" + arg; f(); }` | PRs 8502 and 8513 are meant to, not run; PR 8547 does not |

The files, in the order of the table: `Duration/invalid-type.js`, `Instant/prototype/subtract/argument-duration-max.js`,
`ZonedDateTime/prototype/round/get-start-of-day-throws.js`, `ZonedDateTime/prototype/yearOfWeek/basic.js`,
`Duration/prototype/add/nanoseconds-is-number-max-safe-integer.js` (not run on 8469);
`Duration/prototype/round/order-of-operations.js`, `PlainDate/from/observable-get-overflow-argument-primitive.js`,
`PlainYearMonth/from/observable-get-overflow-argument-primitive.js`;
`Duration/prototype/total/relativeto-fixed-length-units-ignore-relative-date.js`;
`Duration/prototype/round/relativeto-zoneddatetime-slots.js`; `Instant/argument.js`;
`PlainMonthDay/prototype/equals/leap-second.js`;
`ZonedDateTime/prototype/withPlainTime/argument-string-time-designator-required-for-disambiguation.js`.

Checks against false passes:

- A throw after the last line is reached in all 63 passing files without the helpers. The 27 with them were not checked.
- 10 passing files with their last assertion turned around all fail, as in Node.
- 3 files have a strict rerun: 2 pass, the third is the file of `Object.getOwnPropertyDescriptors`.
- `Duration/prototype/round/order-of-operations.js` declares `plainRelativeTo`, as the library does. The library's one was
  renamed for that file.
