---
id: 11123
title: "The locale text of a ZonedDateTime has one name for all names of a time zone"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: stdlib
language_feature: Temporal
goal: standalone-mode
sprint: 79
related: [8527, 9527, 9881, 11120]
assignee: "ttraenkler/claude-test262"
---

# The locale text of a ZonedDateTime has one name for all names of a time zone

## Problem

Test262's `intl402/Temporal/ZonedDateTime/prototype/toLocaleString/time-zone-canonicalized.js` asks for the same locale
text of a time in `Asia/Kolkata` and in `Asia/Calcutta`, which are names of one zone. A program that neither names Intl nor
passes a locale has no DateTimeFormat (#8873), so `toLocaleString` gives the text of `toString`, where each zone keeps the
name it was made with. The linear and native targets fail the test in the full run of runtimes.js.org (2027-01-02, js2
64608bfa07).

## Implementation Plan

`toLocaleString` in `src/stdlib/temporal/zoned-date-time.ts` writes the primary identifier of the zone, as a DateTimeFormat
does. `toString` and `toJSON` keep the name, as Temporal asks for. `toPrimaryTimeZone` in `time-zone.ts` has the rule that
an offset is its own name, and `timeZoneEquals` uses it in place of its own two checks. `startOfDay` and `toPlainDateTime`
lose a local variable each, so the library does not grow.

## Acceptance criteria

- Both names give one locale text, and `toString` still tells them apart.
- Equality of time zones is unchanged, also between an offset and a name.
- No second place knows that an offset has no other name.

## Result

`tests/issue-11123-locale-text-of-a-time-zone.test.ts` passes, and its first case fails on main. The same program built
natively prints `Asia/Kolkata` for both names. The tests of #8527 pass unchanged.
