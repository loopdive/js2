---
id: 9815
title: "js2 --keep-warm: a call can lose its answer when the compiler in the background stops for its memory"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: cli
goal: test262-conformance
sprint: current
related: [9437]
---

# The warm compiler cuts off an answer when it stops

With `--keep-warm`, 1 of 255 runs of a test262 sample (134 files, 4-core container, 2026-12-26) failed with
`ReadRawBytes() failed`: the call got only the first part of its program.

## Cause

The compiler counts as free before its answer is sent, so that the next call finds it. The check for too much memory ran
when the answer of the *first* call was handed to the system. By then the next call could be compiled as well, with the
compiler free again. The process then ended while the second answer was still being written.

## Implementation Plan

- `src/run/warm-compiler.ts`: count the open answers. Cleaning memory, stopping and waiting for the next call happen when
  the last connection has closed, in one place.
- `serveBuilds` takes the memory limit as a parameter, so that a test can reach it without filling 900 MB.

Acceptance: a test with two unread answers and a limit of one byte fails on the old code and passes; the race can no
longer be provoked.

## Result (2026-12-26)

| Calls with a cut answer, many at the same time | Before | After |
| --- | ---: | ---: |
| Limit of 1 MB, 180 calls | 16 | 0 |
| Limit of 900 MB (the default), 180 calls | 0 | 0 |

The new test in `tests/issue-9437-warm-compiler.test.ts` fails on the old code with the error of the sample. A connection
that never closes keeps the compiler alive; the call on its other end ends with its program, and so does the connection.
