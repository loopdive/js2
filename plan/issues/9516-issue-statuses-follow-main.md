---
id: 9516
title: "Issue statuses follow main: close what is done, retire what the removed JS host owned"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: planning
goal: maintainability
related: [2048, 2147, 2148, 8057]
---

# #9516 — Issue statuses follow main

## Problem

The dashboard is rebuilt with every merge, from the `status:` line of the issue files. A merged PR does not change that
line, so finished work stays `ready` or `in-progress` (the automation is #2048). On main `1ae3e52a7e` 1,129 issues were
`ready`, 348 `in-progress` and 80 `in-review`.

## Implementation Plan

- An issue is `done` when its work is on main and one of these holds: its repro agrees with Node on standalone, the
  test262 files it names pass in the standalone baseline of 2026-12-25, or a merged commit delivers what it asks for.
- The repros stay as tests: one program per issue in `tests/fixtures/closed-issue-repros/`, run by
  `tests/helpers/closed-issue-repros.ts` in four test files. Node gives the expected value, so there are no expectations
  to maintain. They keep the code of the issue as it was filed, so `biome.json` leaves them out of the lint.
- An issue about the JS host alone is `wont-fix`: #8057 removed that mode from main.
- `in-progress`, `in-review` and `suspended` without an open PR and without a commit since 2026-12-11 go back to `ready`.
- Every changed file gets one dated line with its evidence. Files that an open PR changes are left alone.
- Quality: one table-driven runner instead of one test per issue, no change under `src/`.

## Result

| Change | Issues |
|---|---|
| to `done` | 465 |
| to `wont-fix` | 60 |
| to `ready` | 180 |

| Status | Before | After |
|---|---|---|
| done | 5,142 | 5,608 |
| ready | 1,128 | 1,030 |
| in-progress | 348 | 28 |
| in-review | 80 | 1 |
| blocked | 79 | 62 |
| backlog | 131 | 124 |
| suspended | 4 | 0 |
| wont-fix | 82 | 142 |

Kept open because the repro still fails: #3484, #4197, #4496, #4564, #7232, #7289, #7367, #7396, #8715. The other `ready` and
`backlog` issues were not checked one by one.
