---
id: 11026
title: "The benchmark refresh fails on a fast machine: lower bounds stand too close to honest times"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci
goal: ci-hardening
related: [3898, 9171, 10089]
---

# The benchmark refresh fails on a fast machine: lower bounds stand too close to honest times

## Problem

Run 53193917495 of "Refresh Benchmarks" (2027-01-01 21:13Z, 92531bb91) failed and published nothing. The guard of #3898
took two native rows for loops that the optimizer had removed:

| Benchmark | measured | lower bound |
| --- | ---: | ---: |
| `string/indexOf` | 4.974 ns | 5 ns |
| `string/startsWith-endsWith` | 2.000 ns | 2 ns |

Both are honest. All lanes of this run were faster, JavaScript in Node too (`indexOf` 10 ns, 16.1 ns in the run before),
and native keeps its distance to JavaScript: 2.0 times as fast for `indexOf` (2.1 in the run before), 5.2 times for
`startsWith-endsWith` (between 3.7 and 7.2 in the last 16 runs in `history.json`). A removed loop is 20 times faster or more.

`benchmarks/harness.ts` asks for a bound of about a quarter of the honest time, so that a faster machine cannot reach it.
Native code got faster since the bounds were set.

## Implementation Plan

Set the bounds again for the rows where the fastest honest time is less than 2.5 times the bound: `concat-short`,
`concat-long`, `indexOf`, `includes`, `trim`, `startsWith-endsWith`, `text-search`. `indexOf` and `includes` take 2 ns instead
of a quarter, because the removed loop of #3898 measured 1.56 ns. The guard itself does not change.

## Acceptance criteria

- The native times of the failed run pass, and the same times divided by 20 are still refused, for every changed row.
- The removed `indexOf` loop of #3898 is refused with the bound of the suite.
- Quality: one test for the honest times of both issues (#10089 and this one).

## Result

Done as planned, tested in `tests/issue-3898.test.ts`. Accepted cost: a loop that only partly collapses, by less than about 4 times, is no longer refused in
these rows.
