---
id: 8913
title: "Background runs neither slow nor break the merge queue"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [4130, 8155, 8833, 8912]
---

# #8913: background runs neither slow nor break the merge queue

## Problem

About 120 runners serve all workflows, and one merge group needs about 61 of them. On 2026-12-24 at 07:30Z a `full_run`
dispatch (run 51535437530) held 80 runners, two matrices of 40. The merge group of PR 8804 (run 51537008011), created at
07:33:48Z, waited 291 s (median) and 537 s (maximum) for a runner per test262 job, and its test262 jobs took more than
12 minutes. Groups without such a run beside them waited 6 to 7 s and took 6.3 to 6.9 minutes (PRs 8801 and 8440, the
same morning). Source: the jobs API, runs created 05:00Z to 07:45Z.

`Refresh npm-compat` follows every merge and had no limit: 26 runners at 07:40Z, right when the next group starts.

A refresh PR can also break the queue. PR 8808 changed four of the six npm-compat files, because only `react-dom` was
measured and no timing changed. `check-npm-compat-promotion.mjs` wanted all six, so its group failed at 07:46Z and took
the groups of 8807 and 8809 with it, which were stacked on it (runs 51538951644 and 51539077123).

## Implementation Plan

- `test262-sharded.yml`: a full run uses 20 runners for the IR matrix and 20 for the legacy matrix (before: 40 each).
- `npm-compat-refresh.yml`: `max-parallel: 8` for the short packages.
- The input `measurement_max_parallel` is removed. Its only user, the site refresh, passed 20, which is now the
  value of every full run.
- `check-npm-compat-promotion.mjs`: the two timing files may be unchanged. The report and the history, each with its
  public copy, stay required, and all six files on disk are still validated.

Every shard still runs. A full run gates no merge.

## Cost

The shards of run 51535437530 took 801 (IR) and 657 (legacy) runner-minutes, with a few IR shards still running. At 20
runners each that is about 40 and 33 minutes instead of about 20 and 16 (computed, not measured).

## Acceptance criteria

- `tests/issue-4130-npm-compat-promotion-fast-path.test.ts`: a refresh without new timings takes the fast path; one
  without the report or the history is refused.
- `scripts/test262-ir-pages-artifacts.test.mjs`, `scripts/test262-ir-site-refresh.test.mjs` and
  `tests/issue-8833-legacy-push-lane.test.ts` hold the new limits, and the merge queue's own shards stay unlimited.
- A merge group that starts beside a full run waits less than a minute (median) for a runner.
