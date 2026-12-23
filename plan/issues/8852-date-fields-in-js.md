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

Acceptance: every field agrees with node over the time range; no getter, setter or `toString` is slower; the test262
verdicts of Date do not change.

## Result

Node 22.24, 2026-12-23, standalone Prepared path, base is the merge of the pull requests of #8845 and #8851, ns per
iteration of a loop that sets the time and reads the field (10th percentile of 61 interleaved runs):

| read | before | after |
| --- | ---: | ---: |
| getFullYear | 90 | 88 |
| getMonth | 99 | 92 |
| getDate | 99 | 93 |
| getDay, getHours, getMinutes, getMilliseconds | 84 to 91 | the same within noise |
| setMonth and getFullYear | 152 | 130 |
| setHours and getHours | 159 | 134 |
| toString | 191 | 182 to 203, the same within noise |

About 80 ns of a getter are the method call around it, not the calendar: the conversion alone takes 16 instead of 18 to
22 ns for a year, month or date. V8 reads a field in 52 to 60 ns in the same loop, and formats `toString` in 765.

A program that uses Date grows by 0.3 to 0.4 % (64,885 to 65,145 bytes for getMonth).

Tried and not taken: the steps in f64 with a reciprocal and `Math.floor` (year, month and date 5 to 10 % slower), and
the pass of #8851 extended to sums and products (no difference here, since the frontend already adds in i32).
