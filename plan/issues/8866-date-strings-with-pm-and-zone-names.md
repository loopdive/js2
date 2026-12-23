---
id: 8866
title: "A date string with PM or a zone name is no longer hours off"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
sprint: current
goal: ir-full-coverage
assignee: ttraenkler/review-thread
related: [2164, 8297]
---

# A date string with PM or a zone name is no longer hours off

## Problem

Found by the review of the open PRs. Since PR 8379 the Prepared path parses date strings with the body the ordinary
pipeline already had, and answers a wrong time without a word. Before, it stopped with a named abort. Measured on main
837d79f823 against Node 25, TZ=UTC:

| Program | Node | main |
| --- | --- | --- |
| `new Date("Jan 1 2000 11:02:03 PM").getTime()` | 946767723000 | 946724523000 |
| `new Date("Sat, 01 Jan 2000 10:00:00 PST").getTime()` | 946749600000 | 946720800000 |
| `new Date("Jan 1 2000 (comment) 10:00").getTime()` | 946720800000 | 946684800000 |
| `d = new Date(253402300800000)`, `new Date(d.toString())` has the time of `d` | true | false |

`rfcFields` in `src/runtime/wasmgc/values/date-parse-body.ts` skipped any letters after the time and ignored everything
behind them. It read exactly four digits of a year, so §21.4.3.2 (`Date.parse(d.toString())` gives back `d`) did not hold
for the years with five and six digits.

## Implementation Plan

- Only `date-parse-body.ts` changes, and `date-time-clip.ts` exports its limit. The letters behind the time are
  read as a word: `AM` or `PM`, then a zone that RFC 2822 §4.3 names. A sign and digits still win over the word (`GMT+0100`).
- A year has four to six digits, an hour one or two, and no digit follows them.
- Behind that only comments in parentheses may stand. Any other text is no date: NaN, which the specification leaves to
  the implementation, instead of a wrong time.
- Quality: month names, AM / PM and zones share one reader (`readWord`) and one table lookup (`byWord`). The month's own
  copy of both goes. Day, year and hour share `digits`.

## Result

- The four programs answer as Node does. Tests: `tests/issue-8297-prepared-date-strings.test.ts` and
  `tests/issue-2164-date-parse-rfc2822.test.ts`.
- A date string that names a time no Date has is NaN (§21.4.1.31 TimeClip); before, `Date.parse("Jan 1 999999")` was a
  number. Tabs and line ends count as spaces. Digits that run on are no date instead of a split by guess.
- 82 strings against Node 25: 64 agree. 16 are an Invalid Date here although Node reads them. Two are read here although
  Node does not: `11:02:03PM` without a space and, as before, a zone behind a date without a time (`Jan 1 2000 -0100`).
- 2,136 strings from random parts of the grammar: none that Node reads gets another number here.
- **Limits:** still no date here, and so an Invalid Date: `January 1 2000`, `Jan 1, 2000`, `1 Jan 2000`, `12/25/1995`, a time
  or a zone behind a comment, nested comments, fractions of a second in this form, and other characters or digits behind
  the date (`Jan 1 2000.`, `10:00 UTC 5`). A year with leading zeros counts as written: `00099` is the year 99, in Node 1999.
- Size of `new Date(str).getTime()`: 43,071 to 44,357 bytes, optimized 9,217 to 10,732. `new Date(0).getTime()` alone: unchanged.
- Two rounds of adversarial review with fresh context, both "not met". First: no range check, tabs, digits run together, the AM
  and PM arms written twice. Second: `Jan 1 2000 PM` was noon, two comments, the range limit written twice, one function
  for all stages. All are fixed (one function per stage now); the year with leading zeros stays, as the four-digit form has
  it so that `toString` can be read back.
