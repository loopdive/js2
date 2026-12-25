---
id: 9406
title: "Date.prototype's toUTCString, toDateString and toTimeString on the Prepared path"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
goal: npm-library-support
parent: 9038
related: [8297, 8713, 8884, 9405]
---

# #9406: toUTCString, toDateString and toTimeString

## Problem

The realm lists these methods but has no algorithm for them: a call ends in the abort "call through a value of a
built-in the realm cannot call". Node writes the `Date:` line of every HTTP message with `toUTCString`, so 9 of the 14
HTTP tests in the sample of Node's own tests ended there (`scripts/node-tests/`, sample 150, seed 8549, 2026-12-25).

## Implementation Plan

- `src/stdlib/date/text.ts`: the writer of `toString`'s text becomes a function of its own (`Date_write`), which
  `Date_text` and the new `Date_partText` call. The day and the time of day are ranges of that text; the UTC text moves
  its fields. No second formatter.
- One contract, `js.object.date-part-text` (the time value, the position in `DATE_PART_TEXTS`), next to
  `date-component`, which works the same way.
- `src/ir/program/dynamic-date.ts`: `dateFieldMethod` answers the three names. `toGMTString` is the same function.
- `native-realm-dates.ts`: the two rows that answer "Invalid Date" are one builder, `textRow`.

Not here: `toLocaleString` and its two siblings, whose text depends on the locale.

Acceptance: the texts equal Node's (TZ=UTC); no second copy of the calendar or clock writer.

## Result

- `toUTCString`, `toGMTString`, `toDateString`, `toTimeString` and `toString` equal Node's for 316 times over the whole
  range, called directly and through a value.
- test262, the 83 files of `Date.prototype.to*` on the IR path: 60 to 70 pass, none lost (base `db5b051cd4`). The rest
  are `toJSON` (9) and `toTemporalInstant` (4), which have no algorithm yet.
- A program that turns a Date into a string grows by 72 bytes. Three million `toString` calls: 319 ms before, 325 ms
  after (best of 9).
- Test: `tests/issue-9406-prepared-date-part-texts.test.ts`.
