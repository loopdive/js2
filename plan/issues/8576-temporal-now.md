---
id: 8576
title: "Temporal library: Temporal.Now and the namespace object"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8062, 8154, 8341, 8373, 8375, 8527]
depends_on: [8527]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Temporal.Now and the namespace object

Step of #8341 on top of #8527: the six functions of `Temporal.Now`, its tag, and the place of `Now` in the object `Temporal`.
As before, a program sees the library only when the mechanism of #8373 exists, so no test262 file turns green by this issue.

## Implementation Plan

### Measurement

`test/built-ins/Temporal/Now` has 66 files. 5 more lie directly under `Temporal`: `prop-desc.js`, `keys.js`,
`getOwnPropertyNames.js` and two in `toStringTag` (2026-12-22).

### Clock and time zone

No new capability is needed.

- **Clock: `Date.now()`.** On the standalone Prepared path it answers 0 on purpose (#8154): a native program holds no clock.
  #8062 is the issue that selects the clock of the embedder. The library calls `Date.now()`, so it follows that change
  without one of its own.
- **Time zone: UTC.** The local time of a native Date is UTC too (#8154), and the library knows no other named zone (#8527).

### Target structure

| Module | Concern |
| --- | --- |
| `now.ts` (new) | SystemTimeZoneIdentifier, SystemUTCEpochNanoseconds, SystemDateTime and the six functions |
| `index.ts` (grows) | one function defines the members of `Temporal` and of `Temporal.Now`, which are not enumerable |

`now.ts` reuses the conversions of `epoch.ts` and `time-zone.ts` and the creating functions of `create.ts`.

### Acceptance

- All 66 files of `Now` pass in Node, and the files directly under `Temporal` but the one that asks for the month types.
- A compiled program with every function gives Node's answers, with no abort body in the library.
- No size grant. No operation exists twice.

## Results

2026-12-22. The library's source runs in Node with the test262 harness; the test262 runner was not used, and the library was
added by hand.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 66 files of `built-ins/Temporal/Now` | 66 | not run |
| the 5 files directly under `built-ins/Temporal` | 4 | not run |
| the program of the issue test, 26 answers | equal to a literal | compared with Node by the test, which the pre-push hook runs |

`getOwnPropertyNames.js` is the file that fails. It asks for all types, and PlainYearMonth and PlainMonthDay do not exist yet.

## Known limits

- Until #8062, a compiled `Temporal.Now.instant()` is 1970-01-01T00:00:00Z. The test262 files compare with `Date.now()`, which
  stands still in the same way, so they do not show it.
- The times have whole milliseconds, because `Date.now()` has no more. The specification allows a reduced precision.
- The library calls the `Date.now` of the program, which the program can replace. #8579 changes that for all built-ins.
