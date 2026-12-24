---
id: 8884
title: "The texts of numbers with a digit count and of dates written in JavaScript and compiled by the compiler itself"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, runtime
language_feature: number, date
goal: ir-full-coverage
related: [8297, 8713, 8803, 8845, 8851, 8852, 8891]
depends_on: [8852, 8891]
---

# #8884 — Number and date texts in JavaScript

#8845 and #8852 moved the arithmetic of `Date` to JavaScript. The project lead decided on 2026-12-23 that functions
without object access follow, each one measured. The next two are the exact decimal text of `toFixed`, `toPrecision` and
`toExponential` (398 lines of hand-written instructions) and the texts of `Date.prototype.toString` and `toISOString`.

## Implementation Plan

A library function could only take and answer f64 numbers. Writing a text needs two things:

- **A text buffer.** `src/stdlib/text.ts` declares five operations (new, get, set, copy, text of). The backend puts their
  instructions in the place of the calls (`native-library-rows.ts`), so no source names an instruction of a backend. The
  writers of digits that both users share are library functions of the same module.
- **int32 numbers passed as i32.** A signature marks a number as `INT32`. The new pass `src/ir/passes/library-words.ts`
  converts such a number where it enters or leaves a function. `narrowIntegers` (#8891) computes with the i32 in between,
  as in any program. A library function without `INT32` keeps its bytes.

Users: `src/stdlib/number/exact-decimal.ts` and `src/stdlib/date/text.ts`. The civil date of a day number
(`src/stdlib/date/calendar.ts`) answers one packed word, for the getters and both texts alike; `toISOString` hands over
the time value instead of seven fields it reads one by one.

Removed: `src/runtime/wasmgc/values/number-exact-decimal-body.ts`, `buildDateToString`, `buildDateIsoString`. What is
left of `date-format-body.ts` and `date-iso-body.ts` serves only the frozen direct compiler (`src/codegen/`).

Acceptance: the texts agree with node on random and edge values; the test262 verdicts of Number and Date do not change;
no function gets slower beyond the noise; no hand-written body and no copy of a digit writer is left in the realm; the
new pass and the text operations live in one module each.

## Result

Node 25, 2026-12-24, standalone Prepared path, before is main 685d94bc61f. Best of 60 interleaved samples per loop on a
shared machine, in ns per call:

| loop | before | after | V8 |
| --- | ---: | ---: | ---: |
| `toFixed(2)`, any value | 215 | 101 | 49 |
| `toFixed(2)`, an integer | 132 | 81 | 46 |
| `toFixed(20)` | 307 | 143 | 81 |
| `toFixed(1)` from 1e15 on | 390 | 216 | 105 |
| `toPrecision(5)` | 214 | 99 | 53 |
| `toPrecision(50)` of 1e-200 | 11,586 | 1,816 | 1,099 |
| `toExponential(8)` | 283 | 144 | 55 |
| `Date.prototype.toString` | 148 | 144 | 552 |
| `toISOString` | 112 | 90 | 419 |

The getters and setters of a Date take the same time as before (within 3 %).

| program | before | after |
| --- | ---: | ---: |
| `toFixed` | 54,462 B | 56,988 B |
| `toString` of a date | 67,988 B | 62,478 B |
| `toISOString` | 69,514 B | 63,370 B |

Compressed (gzip) the first is 3 % larger, the other two are equal.

Checked: 1.28 million random texts and 44 edge values at every digit count against V8, 750,000 random dates of the
whole time range against V8, no difference; `tests/issue-8884-text-in-js.test.ts`; 332 test262 files of `Date` and
`Number.prototype.to{Fixed,Precision,Exponential,LocaleString}` have the same verdicts as before (331 pass).

`scripts/check-compiler-boundaries.mjs` refused to let a file of an active layer go at all. It now accepts that if
`moves` names its new home and that home is an entry of the same layer.

Style of a library function that wants i32: no `: number` on a local, `| 0` on initial values and steps, and
`(a * b + c) | 0` instead of `Math.imul`.

Adversarial review (fresh context, 2026-12-23) of the first version: no wrong text in 1.6 million probes. Fixed: the
cache of compiled functions did not tell int32 from f64 signatures, a fraction was passed as int32, an unused callee,
three copies of a helper, copies of the accessor of the string types, the seven fields of `toISOString`, a third writer of two digits. That version also promised
that every operand of a bitwise operator is an int32, which the review found undocumented and wrong for `>>>`; since
#8891 is on main the promise and its half of the pass are gone, and every operator keeps its meaning. Not taken:
inlining what is left for one caller in the frozen compiler. A second review of the reworked parts found nothing but five
nits, all fixed.
