---
id: 9610
title: "Publishing to the website neither stops the merge queue nor waits twice behind it"
status: done
created: 2026-12-26
completed: 2026-12-26
updated: 2026-12-28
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

## 2026-12-28 — rebuilds keep the original commit date

[The refresh](https://github.com/loopdive/js2/actions/runs/52275060602) validated all 21 files, waited 45 minutes
and deferred publication. On the next rebuild GitHub showed 10:06:42 UTC as both the enqueue and commit time for
the first entry. Its new head b97cdc0c0 had its first check suite at 12:19:42 UTC. The old clock overstated the
work at risk by 133 minutes on that entry.

Use the first check suite of each current group head. Entries waiting for a head have no checks to lose.
A head whose checks are unavailable must keep the wait active. Keep the two-minute window and both age limits.

The revised gate reported 13 minutes at 12:32 UTC against the live queue and deferred the push as intended.
The same head at 12:20:42 UTC counts as one minute in the regression test. The 48 gate and 50 benchmark
lifecycle tests passed. The wait now caps the last sleep at the remaining time.
