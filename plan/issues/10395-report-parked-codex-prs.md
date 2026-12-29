---
id: 10395
title: "Report Codex PRs that failed in the merge queue, and take them over after a week"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: ci-hardening
related: [2547, 10391]
assignee: "ttraenkler/claude-hooks"
---

# Report Codex PRs that failed in the merge queue, and take them over after a week

## Problem

A Claude session subscribes to its PR and hears of a failure in the merge queue. A Codex session cannot subscribe, and it
may be out of budget. Most PRs come from Codex, so a parked one can be left without anybody knowing.

Project-lead decision, 2026-12-28: report them to the lead session as Codex PRs. It waits a week for Codex before another
agent takes one over.

## Implementation Plan

- `.github/workflows/parked-codex-prs.yml` runs `scripts/parked-codex-prs.mjs` once a day. It comments on the standing
  PR 10177 of #10391, which the lead session already subscribes to.
- A PR counts when it is open, on a `codex/` branch, labelled `hold` and parked by the queue's bot (`parkedAt`). It
  waits since its last park or last commit, whichever is later. From seven days on, `report` lists it for take-over.
- The report is computed anew each day, so nothing has to remember the week. The deadline is what matters here, so a
  daily message is enough and spares the session one message per failure.
- Reused: the marker of `auto-park-merge-group-failure.mjs`, `ALARM_PR` of `main-red-alarm.mjs`, `ghWithRetry`.
- Acceptance: due from exactly seven days on; a `hold` that Codex set itself is not reported; silent when none is parked.

## Result

Dry run on the open PRs of 2026-12-28, 13:54Z: of 24 PRs with `hold`, 22 are on a `codex/` branch and one of them,
PR 10058, was parked by the queue. It is listed as waiting. The others were held by hand.
