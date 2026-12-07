---
id: 7907
title: "Serial re-run timeout (180 s) is below the slowest healthy root file (788 s on Node 25)"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
related: [7860, 7901, 7950, 7350]
---

# #7907 — The serial re-run timeout must cover the slowest healthy file

## Problem

`runFiles` (`scripts/known-failures-gate.mjs`) re-runs each file that was in flight when a batch timed out, serially
and alone. It scores the file red as `timeout` if that re-run takes longer than `KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC`
(default 180 s, #7860). Some healthy root files take far longer than that alone, so a batch timeout that catches one in
flight turns a passing file red. This was found under #7901.

## Measurements

`tests/issue-7350-b3e-number-radix.test.ts` run alone, locally, 4 cores, 2026-12-07:

| Node | file wall time | the 9 `S15.7.4.2` prelude rows |
|---|---|---|
| 22.23.5 | 432 s | 193 s |
| 25.9.0 (the version issue-tests.yml uses) | 788 s | 349 s |

Splitting the S15 rows into their own file would leave both halves over 180 s on Node 25, so a split alone does not
fix it.

## Implementation Plan

Branched from #7950's branch, which also touches `known-failures-gate.mjs`. It queues after #7950.

- `scripts/known-failures-gate.mjs`:
  - `serialFileTimeoutMs` defaults to 1200 s. That is 788 s with room for a slower runner, and below the 30-minute
    batch timeout. The deadline cap (`untilDeadlineMs`) still bounds every re-run.
  - New `warnSlowFiles(results, label)`, called once at the end of `runFiles`. It prints a GitHub `::warning::` for
    each file whose wall time is over half the serial timeout, so a file drifting towards it is split before its
    re-run is scored red.
- `scripts/lib/known-failures-reporter.mjs`: the `end` entry carries `startTime` and `endTime`, as in vitest's JSON
  report. The start is when a worker picked the file up. That is the only new data `warnSlowFiles` needs.
- `tests/issue-7907-serial-timeout-slow-files.test.ts`:
  - the reporter's wall time;
  - the warning at the 1200 s default, and only for slow files;
  - the environment override.
- **Code quality:** one new function next to `serialFileTimeoutMs`, which it reads; no new environment variable.

**Acceptance:**

- the new test fails on base and passes on head;
- `issue-7860`, `issue-7014`, `issue-7014-integrity` and `issue-7901` stay green.

## Not done here

- In a parallel pass, a file's wall time includes contention with its neighbours. The warning can therefore name a
  file that runs under half the timeout alone. This is deliberate: it is an early signal, not a verdict.
- Splitting `issue-7350-b3e-number-radix` remains worthwhile for shard balance. The warning will name it on every
  run until then.

## Result

Gate tests pass: 47/47 across issue-7907, issue-7860, issue-7014, issue-7014-integrity and issue-7901.
