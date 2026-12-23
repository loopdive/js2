---
id: 8852
title: "The fields of a Date written in JavaScript and compiled by the compiler itself"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, runtime
language_feature: date
goal: ir-full-coverage
related: [8297, 8845, 8851]
depends_on: [8845, 8851]
---

# #8852 — The fields of a Date in JavaScript

The pilot #8845 moved `Date.UTC` to JavaScript. Its trial with the field getters gave the right values, but reading a
month took 136 instead of 111 ns, because every integer step ran in f64. #8851 gives the compiler the i32 division.

## Implementation Plan

- `src/stdlib/date/calendar.ts`: `DATE_COMPONENT` (`js.object.date-component`) and its helper `CIVIL_FIELD`, the civil
  date of a day number by Neri and Schneider with int32 steps, `(x / n) | 0`.
- `src/ir/self-hosted-ir.ts`: a library function gets the int32 pass of #8851, which only a program's own functions got.
- The formatter of `Date.prototype.toString` reads the civil date from the same helper, so the realm has one conversion.
- Removed: `src/runtime/wasmgc/values/date-component-body.ts` and the realm's use of `buildDateCivilFromDays`, which
  stays for the frozen direct compiler (`src/codegen/`) only.

Acceptance: every field agrees with node over the time range; no getter or setter is slower; the test262 verdicts of
Date do not change; the realm keeps one conversion from a day number to a civil date, and no hand-written field body.

## Result

Node 22.24, 2026-12-23, standalone Prepared path; the base is the branch of #8845 with main and #8851. A loop sets the
time and reads the field; medians of three runs of 61 interleaved samples on a busy machine, so the ratio counts:

| loop | after / before |
| --- | ---: |
| getFullYear | 0.97 to 1.01 |
| getMonth, getDate | 0.94 to 0.96 |
| getDay, getHours, getMinutes, getMilliseconds | 0.96 to 1.08, noise around 1 |
| setMonth and getFullYear, setHours and getHours | 0.79 to 0.90 |
| toString | 1.01 to 1.03 |

Most of a getter is the method call around it. The component function alone takes 17 instead of 19 to 22 ns for a year,
month or date. `toString` pays for the way from its i64 day number to the library's f64 and back.

A program that uses Date grows by 0.3 % (64,885 to 65,070 bytes for getMonth).

Checked: the fields and the packed date of all 200,000,001 days of the time range against an independent calendar, and
the compiled getters, setters and `toString` against V8 on samples (adversarial review, no difference); the Math
library's functions keep their bytes; 280 test262 files of `built-ins/Date` have
the same verdicts.

Tried and not taken: the steps in f64 with a reciprocal and `Math.floor` (year, month and date 5 to 10 % slower), and
the pass of #8851 extended to sums and products (no difference here, since the frontend already adds in i32).
