---
id: 10407
title: "Count flag searches after single-unit lowering"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: easy
task_type: bugfix
area: compiler
goal: npm-library-support
related: [10398, 10399]
---

## Problem

The combined standalone controls on 2a1a1782f passed 142 of 143 checks.
Combining only 5baadf84bfb9 and 5593042d3743 reproduced the failed
assertion in the shadowed `global` case. Its result remained 11 and it
called the flags getter once. The general search ran zero times and
the single-unit helper ran once. The test only counted the former.

## Implementation Plan

In `tests/issue-10399-regexp-match-flags.test.ts`, have `protocolCounts`
add the two exact search counts. Preserve the difference between zero
calls and no identifiable search helper. Keep all four expected return
values and all five call counts per case. Run the tests on the flags
branch alone and with the single-unit search and related npm changes.

## Verification

On 28 December 2026 all four protocol tests passed on the flags branch
alone. With both changes on top of 2a1a1782f, all 49 checks in the four
affected match, single-unit and repeated-search suites passed. Tests
still require exactly two searches for the global Unicode case, one
for the shadowed getter and none for the two guarded cases. A missing
pair of helpers would return an undefined count and fail the comparison.
Only the observation in the test changed.
