---
id: 9610
title: "Publishing to the website neither stops the merge queue nor waits twice behind it"
status: done
created: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [3915, 9455]
---

# #9610 — Publishing to the website and a busy merge queue

## Problem

`benchmark-refresh.yml` pushed eight commits to main on 2026-12-25. Its gate lets a push into a busy queue once the
data is six hours old. The one at 22:49Z came 15 minutes into a round (queue 21, run 51855475699): GitHub rebuilt all
eight groups, and with a full test262 run beside them the next PR landed only after 23:05Z.

The other way round, a deployment waits for the queue: run 51859852919 was built at 22:56:34Z and then waited until
23:06Z for a second runner, behind 160 test262 jobs, only to publish the finished artifact.

## Implementation Plan

- `scripts/main-push-queue-gate.mjs`: `--wait-minutes N`. A push past the floor waits until the oldest merge group is at
  most two minutes old (a round has landed, the next groups are new), at most N minutes; then it goes on as before.
  Both queue queries share one helper.
- `benchmark-refresh.yml` waits up to 45 minutes, longer than a round (17 to 28 minutes).
- `deploy-pages.yml`: one job builds and publishes, so it waits for a runner once.

Acceptance: tests for the wait, its limit and an unreadable queue; the next refresh in a busy queue pushes within two
minutes of a landing.
