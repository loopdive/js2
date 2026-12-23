---
id: 8755
title: "Temporal library: say each thing once"
status: in-progress
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8504, 8516, 8520, 8579, 8712, 8756]
depends_on: [8579]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: say each thing once

The reviews of the types (#8504, #8516, #8520) found the same code in several places and two conditions that cannot be false. None
of it is wrong, so it did not hold up the types. This issue removes it and changes no behaviour.

## Implementation Plan

One commit for each point. After each, every Temporal test in node and the compiled table of issue 8712 (519 answers, before and
after the built-ins are replaced).

1. **Receivers.** Each of the eight types has five lines that take the slots or throw. `requireSlots(map, value, name)` beside
   `getSlots` in `intrinsics.ts` does it once.
2. **Units and increment.** `getDifferenceSettings` (`options.ts`) and `roundDuration` (`duration-round.ts`) make the same two
   checks. One function in `options.ts`.
3. **`roundDuration`** reads, checks and computes in 39 lines. The settings become a function of their own, as in `options.ts`.
4. **`toString`** of Duration, PlainTime and PlainDateTime begins with the same four lines. One function in `options.ts`. Instant
   and ZonedDateTime read an option between them, which a program can see, so they keep their own.
5. **Conditions that cannot be false.**
   - `atEnd(cursor)` in `takeComponents` (`duration-parse.ts`): the caller checks it again.
   - `parsed.date === undefined` in `parseTemporalInstantString` (`iso-parse.ts`): the string always has a date. The type says
     otherwise because the parser of a time shares it. The type of a time gets no date, and the cast in
     `parseTemporalDateTimeString` goes too.
   - The early answer in `totalRelativeDuration` (`duration-relative.ts`): the line after it gives the same number.
6. **Getters.** 16 getters (`calendarId`, `era` to `inLeapYear`) stand in PlainDate, PlainDateTime and ZonedDateTime, ten of them
   in PlainYearMonth, three in PlainMonthDay. A new module defines them once. Each type still gets functions of its own, as the
   specification has them.

### Quality

- The library is shorter, in lines and in characters of the linked text. Only the getters get a new module.
- No function has a parameter or a branch for one user.

### Acceptance

- The Temporal files of test262 in node, the tests of the types and the compiled table pass after every commit.
- A getter is not slower when compiled.

## Results

To be filled in.
