---
id: 8798
title: "The park job removes a red entry from the merge queue"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [2547, 3914, 8545]
---

# #8798: the park job removes a red entry from the merge queue

## Problem

A PR that fails in the merge queue gets `hold` from the park job, which then tries to remove it from the queue. That
call fails with `FORBIDDEN: Resource not accessible by integration`, because `GITHUB_TOKEN` may not change the queue
(read in the job logs of runs 51242569127, 51265899988, 51283771067 and 51296236395). The red PR stays in the queue
until the next group finishes, and the groups built on top of it fail too. On 2026-12-23 PR 8520 failed at 03:57 UTC and
left at 04:09; the four groups for 8622, 8595, 8635 and 8596 failed with it.

The exception also ends the job before it writes its comment and before it parks the other members of the group.

## Implementation Plan

- `.github/workflows/auto-park-merge-group-failures.yml`: mint the App token that `auto-enqueue` and `auto-arm-merge`
  already use, and pass it as `QUEUE_TOKEN`.
- `scripts/auto-park-merge-group-failure.mjs`: only the queue calls use `QUEUE_TOKEN`. Label and comment keep
  `GITHUB_TOKEN`, so they still come from `github-actions[bot]`. The comment is written before the queue call.
- `tests/issue-8798-park-dequeue-token.test.ts`: runs the script against a fake `gh` and checks the token and the
  order of the calls.

Acceptance: the test passes. After the merge, the next park run ends green and its PR leaves the queue at once.
