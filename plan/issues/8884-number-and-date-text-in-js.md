---
id: 8884
title: "The texts of numbers with a digit count and of dates written in JavaScript and compiled by the compiler itself"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, runtime
language_feature: number, date
goal: ir-full-coverage
related: [8297, 8713, 8803, 8845, 8851, 8852]
depends_on: [8852]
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
- **int32 numbers without conversions.** A signature marks a number as `INT32`. The new pass
  `src/ir/passes/library-words.ts` passes such a number as i32 and computes the operands of bitwise operators in i32.
  It holds a promise only the library makes, so a program's functions never see it, and a library function without
  `INT32` keeps its bytes. `forwardInt32Words` (#8851) and `narrowCounters` remove what is left.

Users: `src/stdlib/number/exact-decimal.ts` and `src/stdlib/date/text.ts`. The civil date of a day number
(`src/stdlib/date/calendar.ts`) answers one packed word, for the getters and both texts alike; `toISOString` hands over
the time value instead of seven fields it reads one by one.

Removed: `src/runtime/wasmgc/values/number-exact-decimal-body.ts`, `buildDateToString`, `buildDateIsoString`. What is
left of `date-format-body.ts` and `date-iso-body.ts` serves only the frozen direct compiler (`src/codegen/`).

Acceptance: the texts agree with node on random and edge values; the test262 verdicts of Number and Date do not change;
no function gets slower beyond the noise; no hand-written body and no copy of a digit writer is left in the realm; the
new pass and the text operations live in one module each.

## Result

Node 25, 2026-12-23, standalone Prepared path, base 5bbb7fae629. Best of 14 to 60 interleaved samples per loop on a
shared machine, in ns per call:

| loop | before | after | V8 |
| --- | ---: | ---: | ---: |
| `toFixed(2)`, any value | 248 | 145 | 61 |
| `toFixed(2)`, an integer | 134 | 117 | 50 |
| `toFixed(20)` | 321 | 207 | 89 |
| `toFixed(1)` from 1e15 on | 226 | 201 | 71 |
| `toPrecision(5)` | 234 | 143 | 62 |
| `toPrecision(50)` of 1e-200 | 13,059 | 2,483 | 1,276 |
| `toExponential(8)` | 325 | 211 | 64 |
| `Date.prototype.toString` | 250 | 239 | 544 |
| `toISOString` | 188 | 150 | 409 |

`toString` alone varies by 10 % from run to run in both versions; over all runs of the day the two are equal within 4 %.

| program | before | after |
| --- | ---: | ---: |
| `toFixed` | 54,462 B | 56,204 B |
| `toString` of a date | 73,120 B | 67,625 B |
| `toISOString` | 75,122 B | 68,079 B |

After `wasm-opt -O3` and gzip the sizes are within 2 % of each other.

Checked: 1.28 million random texts and 44 edge values at every digit count against V8, 750,000 random dates of the
whole time range against V8, no difference; `tests/issue-8884-text-in-js.test.ts`; 332 test262 files of `Date` and
`Number.prototype.to{Fixed,Precision,Exponential,LocaleString}` have the same verdicts as before (331 pass).

Style of a library function that wants i32: no `: number` on a local, `| 0` on initial values and steps, and
`(a * b + c) | 0` instead of `Math.imul`.

Adversarial review (fresh context, 2026-12-23): no wrong text in 1.6 million probes. Fixed: the cache of compiled
functions told int32 and f64 signatures not apart, the contract of `INT32` was not written down and `>>>` not refused,
a fraction passed as int32, an unused callee, three copies of a helper, the seven fields of `toISOString`, a third
writer of two digits. Not taken: remembering the word of a sum for a second user in the pass (no source has one, and a
word defined in one branch must not serve another), and inlining what is left for one caller in the frozen compiler.
