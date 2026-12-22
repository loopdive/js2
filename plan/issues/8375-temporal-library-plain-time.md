---
id: 8375
title: "Temporal library: the shared modules and Temporal.PlainTime"
status: done
completed: 2026-12-22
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

- Node: `tests/issue-8375-temporal-plain-time-node.test.ts` evaluates each of the 493 files with the harness against the
  linked library and names the three that fail. It takes about 4 s.
- Prepared path: the linked library with a small consumer compiles with no abort body, after each module.
- `tests/issue-8375-temporal-plain-time.test.ts` compiles one program with 60 answers. They are a literal, so an error of
  the library shows there too.

### Acceptance

Correctness:

- All 493 files but the three named above pass in Node.
- The linked library compiles on the strict Prepared path with zero abort bodies.
- A sample of the 493 files, every 12th, is compiled on the Prepared path, and each refusal is listed with its cause. The
  run over all 493 comes with the image of #8374: at 17 to 26 s of compile CPU per passing file it would take hours.
- A program with calls of every method gives the answers that the specification asks for, also when it is compiled.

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
| `BigInt.asIntN` | refused | not used | none |
| a function or method that reads a class of the script | refused (#7842) | the record `constructors` in `create.ts` (#8527) | none |
| a `const` function called from another function | throws a ReferenceError at run time | hoisted functions only | PR 8427 |
| object spread in a function | refused | the fields are written out | none |
| `Object.create(null)` that is then written to | refused | reads only | PR 8488 |
| a function that returns a string literal or a number literal, `"auto" \| 1` | refused | numeric constants for `auto` and `minute` | none |

The repros in a throwaway tree with PRs 8478, 8378, 8408, 8454 and 8427 show that the first three and the `const`
function work there. `mathematical.ts` keeps only `modulo` when PR 8454 lands, and `epoch.ts` can use BigInt arithmetic
when the BigInt pull requests land. PR 8488 was not tried.

## Known limits

- `newTarget.prototype` is read before the arguments are converted. The specification converts them first. A class cannot
  express that order.
- The library calls built-ins that a program can replace. After `WeakMap.prototype.get = () => …` a getter of `PlainTime`
  answers what that function returns; `Array.prototype.includes` and `some` are used the same way. See below.
- `toBigInt`, the conversion of the first argument of `Temporal.ZonedDateTime`, traps for three kinds of input. Measured on
  7fc6ff9a0c on 2026-12-22 with 22 inputs, of which 18 give the right answer and one, `Object(BigInt("1"))`, cannot be
  created there:
  - a `Date`: `date[Symbol.toPrimitive]` has no answer. Repro: `function tp(x) { return x[Symbol.toPrimitive]; }
    tp(new Date(0));`. The specification throws a TypeError.
  - a Symbol: `BigInt(Symbol())` traps where it must throw a TypeError.
  - a function: `o[k]` with `k = "valueOf"` traps for a function. The specification throws a SyntaxError.
- `Object.prototype.toString.call(value)` traps on an object with `Symbol.toStringTag` (#8376).
- Until #8527, `balanceTime` gives a time record with -0 nanoseconds for a whole number of days before 0. A program does not
  see it here: `Temporal.PlainTime` turns -0 into 0 when it creates the object. The getters of `Temporal.ZonedDateTime` read
  the record itself, so #8527 has the fix.

## What the mechanism of #8373 has to provide

- The library's own scope. In the linked form each of its helpers is a name of the script.
- The original built-ins. The library must see `WeakMap`, `Array`, `Math`, `BigInt` and `Object` as they were before the
  program ran.

## Results

2026-12-22, at 7fc6ff9a0c: this branch with b9aad76f32, the head of #8337 of that day, merged in.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 493 files of `built-ins/Temporal/PlainTime` | 490 | not run in full |
| every 12th of them, 41 files | 41 | 19 pass, 22 are refused |
| the program of the issue test, 59 answers | reference | all equal |
| 132 calls, 12 for each of ten methods and for the getters | reference | all equal, with the library of bcca5c4d89 on base 474d83a909 |

None of the 22 refusals is in the library:

- 20 files include `temporalHelpers.js`, which has a `??` on a dynamic value (PR 8478). Behind it waits a second refusal of
  the same file, a `const` object literal that a closure reads by a computed key (#8492).
- `prototype/since/leap-second.js` includes it too and is refused earlier: a top-level `let` that changes its type.
- `from/options-wrong-type.js` contains a BigInt literal.

The 19 files that pass need 16.8 to 25.9 s of compile CPU each. No body of the library aborts in them.

Comparison with the polyfill in Node, about 1.2 million random calls: the differences are errors of the polyfill, which
accepts strings that the grammar does not have, for example two spaces between date and time. A review with an
independent BigInt model found no wrong value in 400,000 roundings.

Cost of the library with one line of program, library of 77b4d60108, one run on a loaded machine: 525,927 bytes, 26.1 s
of compile CPU in a new process and 22.3 s for a second compile, 16.6 ms for the first start and 0.6 ms for the second.
With `main` at f1df84e337 merged in, which skips self checks since PR 8398: 19.3 s and 16.9 s.

### The typed route for arithmetic

The plan of #8341 sends pure number functions through `self-hosted-ir.ts` as typed f64 functions. That was not done here.
Of the 116 functions of the library, 12 take and return only numbers or a boolean: `isLeapYear`, `isoDaysInMonth`,
`isAlphaCode`, `isLowercaseCode`, `isDigitCode`, `abs`, `truncate`, `modulo`, `floor`, `wholeSecondsIn`, `isBetween` and
`clamp`. All are a few lines long. The other arithmetic takes or returns records, which that route cannot carry. The
library is one script here, so taking the 12 out needs the link step of #8373. Whether it pays is not measured.
