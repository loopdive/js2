---
id: 10392
title: "Remove the CI polling from the agent instructions, and the hooks that nothing runs"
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
related: [6796, 2786, 3121, 10391]
assignee: "ttraenkler/claude-hooks"
---

# Remove the CI polling from the agent instructions, and the hooks that nothing runs

## Problem

The project lead's rule is that agents never poll GitHub, but several instructions still told them to:

- `/test-and-merge` waited in an endless loop for `.claude/ci-status/pr-<N>.json`. #6796 deleted that feed, so the loop
  never ended. It then told the agent to merge with `--admin`.
- `/dev-self-merge` and the developer agents (Claude and Codex) started `gh run watch` or a 30-second loop.
- The session start checklist started two pollers. One of them served `pr-drift-detect.yml`, which no longer exists.
- A `FileChanged` hook watched the deleted feed.
- Six hook scripts under `.claude/hooks/` and `scripts/test-and-merge.sh` were not run by anything.

## Implementation Plan

- State the rule once, in `/dev-self-merge` under "After you open the PR": subscribe to the PR where that is possible,
  start the next task, look once at a natural stop. Everything else points there.
- Delete the feed's hook, the two watchers and their protocol, and the scripts that nothing runs.
- `scripts/poll-merged-pr-issues.mjs` keeps its single pass (`npm run issues:pr-status`) and loses the watch mode.
- Acceptance: no instruction tells an agent to wait for CI in a loop, to merge with `--admin` as a developer, or to read
  the ci-status feed; `.claude/settings.json` names only hooks that exist.

## Result

Done as planned. What stays on purpose:

- the scheduled workflows of the merge queue (`auto-enqueue`, sweeper and others): they catch events that GitHub loses;
- Symphony's 30-second interval (`WORKFLOW.md`): it runs on a local machine that receives no webhooks;
- `.claude/hooks/prevent-background-loops.sh`: nothing runs it yet, but it blocks endless background loops, so wiring it
  up is an open decision.
