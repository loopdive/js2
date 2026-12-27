---
id: 9662
title: "Queue entries share one test262 run also when GitHub builds the same commits again"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: ci-hardening
---

# Queue entries share one test262 run also for repeated commits

## Problem

On 2026-12-26 at 01:31Z all eight entries of a queue round measured test262 on their own: 640 shards instead of 80,
beside the daily full run. PR 9356 had gone to the front of the queue at 01:16Z and left it at 01:31Z. GitHub then built
exactly the commits of 01:13Z again, so each commit had two runs, one of them cancelled. `runReader` took two runs of a commit
for none, no entry saw another one to share with, and each logged `Step: measure`.

It also happened on 2026-12-25 at 05:23Z for one commit (9 of 760 commits since 2026-12-24 12:00Z have two runs).

## Implementation Plan

`scripts/queue-test262-batch.mjs`: the newest run of a commit counts. It belongs to the group that is in the queue now;
the older ones belong to groups that GitHub has replaced.

## Acceptance criteria

- Two entries whose commits each have a cancelled older run share one measurement.

## Result

The new test in `scripts/queue-test262-batch.test.mjs` fails without the change (nothing is deferred) and passes with it.
