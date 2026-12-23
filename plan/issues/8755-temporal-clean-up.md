---
id: 8755
title: "Temporal library: say each thing once"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8504, 8516, 8520, 8579, 8663, 8712, 8756]
depends_on: [8579]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: say each thing once

The reviews of the types (#8504, #8516, #8520) found the same code in several places and two conditions that cannot be false. None
of it is wrong, so it did not hold up the types. This issue removes it and changes no behaviour. One wrong answer that #8579 had to
leave goes with it (point 7).

## Implementation Plan

One commit for each point. After each, every Temporal test in node and the compiled table of issue 8712 (519 answers, before and
after the built-ins are replaced).

1. **Receivers.** Each of the eight types has five lines that take the slots or throw. `requireSlots(map, value, name)` beside
   `getSlots` in `intrinsics.ts` does it once.
2. **Units and increment.** `getDifferenceSettings` (`options.ts`) and `roundDuration` (`duration-round.ts`) make the same two
   checks. One function in `options.ts`.
3. **`roundDuration`** reads, checks and computes in 39 lines. The settings become a function of their own, as in `options.ts`.
   Three types with the same fields (`RoundSettings`, `Rounding`, `DifferenceSettings`) become one and an extension of it.
4. **`toString`** of Duration, PlainTime and PlainDateTime begins with the same four lines. One function in `options.ts`. Instant
   and ZonedDateTime read an option between them, which a program can see, so they keep their own.
5. **Conditions that cannot be false.**
   - `atEnd(cursor)` in `takeComponents` (`duration-parse.ts`): the caller checks it again.
   - `parsed.date === undefined` in `parseTemporalInstantString` (`iso-parse.ts`): the string always has a date. The type says
     otherwise because the parser of a time shares it. The type names the date that a record has, and the cast in
     `parseTemporalDateTimeString` goes too.
   - The early answer in `totalRelativeDuration` (`duration-relative.ts`): the line after it gives the same number.
6. **Getters.** 16 getters (`calendarId`, `era` to `inLeapYear`) stand in PlainDate, PlainDateTime and ZonedDateTime, ten of them
   in PlainYearMonth, three in PlainMonthDay. One definition for all, if a compiled program does not pay for it. It does, so they
   stay (see Results).
7. **The error classes.** A program that replaces the global `RangeError` got its own class from the library, because the Prepared
   path could not construct a kept class. It can since #8663, so `intrinsics.ts` takes the two classes at the start like every
   other built-in.

### Quality

- The library is shorter, in lines and in characters of the linked text. No new module.
- No function has a parameter or a branch for one user.

### Acceptance

- The Temporal files of test262 in node, the tests of the types and the compiled table pass after every commit.
- A compiled program is not larger and not slower, except for what point 7 costs.

## Results

2026-12-23, on 8af4d6c086 (the branch of #8579 with main d92547eaee), points 1 to 5 in seven commits.

| | Before | After |
| --- | --- | --- |
| lines of `src/stdlib/temporal` | 5,909 | 5,889 |
| characters of the linked text | 158,516 | 157,617 |
| bytes of a compiled program with the library | 707,132 | 706,871 |
| 300,000 reads of `PlainDate.year`, compiled, median of 22 | 324 ms | 324 ms |
| 300,000 reads of `PlainDate.dayOfWeek`, compiled, median of 22 | 391 ms | 395 ms |

The two reads were measured in turn on a machine that other work used too; the differences are within the noise.

After each commit that changes the linked text, 22 test files ran: 111 cases in node, among them the Temporal files of test262,
and the compiled table of issue 8712 with 519 answers, before and after the built-ins are replaced. All passed.

**The error classes** (point 7), measured after the merge with main 7652be44c3, with its compiler, 2026-12-23 11:08:

| | #8579 | Points 1 to 5 | With point 7 |
| --- | --- | --- | --- |
| bytes of a compiled program with the library | 670,865 | 670,931 | 678,650 |
| 300,000 reads of `PlainDate.year`, median of 40 | 188 ms | 186 ms | 191 ms |
| 300,000 reads of `PlainDate.dayOfWeek`, median of 40 | 265 ms | 265 ms | 269 ms |

A kept error class costs 7,719 bytes, 1.2 %: the program has the code that constructs a class through a value. That is the price of
the right error. The trace of #8579 shows no line of the library any more, and the compiled table passes.

There is no compiled case for a program that replaces `RangeError`, because the Prepared path cannot replace a built-in global.
`RangeError = 5` and `globalThis.RangeError = 5` are refused. `var g = globalThis; g.RangeError = 5;` compiles, reports no abort
body and traps with `unreachable`; `g.foo = 5` works. Two cases in node check it instead.

**The getters stay in the classes.** A module of 145 lines gave each type its own getters from one definition, and took 79 getters
and 369 lines out of the classes. Compiled, it had the same answers. But its getters are functions that remember which type they
belong to, and the program defines them by a name that it computes. That brings more of the runtime into every program with the
library: 758,794 bytes and not 707,132, 7 % more. Two other forms, one that remembers a map in place of a function and one
without property descriptors, cost about as much. Most of the timed loops over a getter were slower too, in a comparison that
was less careful than the one above.
