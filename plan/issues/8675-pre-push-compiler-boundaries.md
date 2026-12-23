---
id: 8675
title: "The pre-push hook checks the compiler boundary inventory"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [3518, 7558, 8545]
---

# #8675: the pre-push hook checks the compiler boundary inventory

## Problem

A new file under `src/` needs a row in `scripts/compiler-boundaries.json`. Only the merge queue checks that. Of the 14
PRs parked by the bot on 2026-12-23 at 00:45 UTC, eight (8302, 8319, 8378, 8381, 8385, 8390, 8394, 8485) add a file
without its row, read from their queue logs and branches. Each failure costs the group its run, and the groups built on
top of it fail as well.

## Implementation Plan

- `.husky/pre-push`, section 6: run `check:compiler-boundaries:inventory` against the merge base with main, before the
  changed root tests. This is the queue's own check, not a copy.
- The lookup of the main ref moves out of the issue-id block, because both gates need it.
- `tests/hooks/pre-push-pushed-refs.test.ts`: the push is blocked, the file is named, the root tests do not start.

Acceptance: the check fails on 8390 and 8485 and passes on 8608, which is clean.

## Result

All three as expected, run on 2026-12-23. The check takes about 9 seconds on a 4-core container.
