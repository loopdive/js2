---
id: 9385
title: "A hung website deploy ends by itself"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: infrastructure
area: ci
goal: performance
related: [3788, 4217, 9171]
---

# #9385: a hung website deploy ends by itself

## Problem

Run 51744190258 of `deploy-pages.yml` hung in its checkout step on 2026-12-25 from 07:03Z. Only one deploy runs at a
time, so every later one waited behind it until it was cancelled by hand at 07:49Z. Without a limit GitHub ends such a
job after six hours.

Durations of the last 100 successful runs (GitHub API, 2026-12-25):

| Part | Median | Longest | Limit |
|---|---|---|---|
| Checkout step | 93 s | 124 s | 10 min |
| `build` job | 294 s | 1026 s | 40 min |
| `deploy` job | 20 s | 32 s | 15 min |

The 1026 s come from a run that read all IR measurements again without a cache.

## Implementation Plan

- `deploy-pages.yml`: `timeout-minutes` on both jobs and on the checkout step.
- `tests/issue-4217-refresh-redeploys-pages.test.ts`: each job and the checkout step have a limit.

## Acceptance criteria

- A hung checkout releases the queue after 10 minutes, any other hang after 40.
- No limit is below twice the longest measured duration.
