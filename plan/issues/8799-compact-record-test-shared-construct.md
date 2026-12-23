---
id: 8799
title: "test: the compact-record test looks for a value's `new` in the shared construct function"
status: done
assignee: ttraenkler/session-j
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
sprint: current
feasibility: easy
task_type: test
area: ir
goal: ir-full-coverage
related: [7983, 8585]
---

# #8799 — `issue-7983-compact-records` is red since #8585

## Problem

`tests/issue-7983-compact-records.test.ts` fails on main since #8585: `make: expected false to be true`. The test wants
`function make(C, n) { return new C(n); }` to call the ordinary object factory itself. Since #8585 a `new` of a value
calls the shared function `__construct:1`, and that calls the factory.

The queue runs only changed test files, so nobody saw it.

## Is it a slow-down?

No. `make` never had the compact form: the test asked for the ordinary factory there. A `new` of a known constructor
still allocates a compact record directly; its rows in the test are unchanged and pass.

One million constructions of `function Point(x, y) { this.x = x; this.y = y; }`, 2026-12-23, median of 9 runs, three
processes each in turn, on a machine with other work:

| Loop | `31196d4d9e`, before #8585 | main `5ebde8727b` |
|---|--:|--:|
| `new Point(i, 2)` | 171, 151, 166 ms | 164, 167, 170 ms |
| `make(Point, i, 2)` | 160, 217, 191 ms | 177, 158, 172 ms |

## Implementation Plan

- The test asks `__construct:1` for the ordinary factory, and `make` for its call of `__construct:1`.
- Code quality: one row changes, no new helper.

## Acceptance criteria

- The test passes and still fails where `make` or the shared function allocates in another way.

## Result

The 57 test files with `compact`, `record` or `construct` in their name: 40 tests fail before #8585 and the same 40 on
main; the one more on main is this one. The 40 are older and not part of this change.
