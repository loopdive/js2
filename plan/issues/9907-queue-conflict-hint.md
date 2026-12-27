---
id: 9907
title: "The queue's conflict comment no longer advises to merge the other pull request"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [9579, 9584]
---

# #9907: after a conflict with a queued pull request, merge main once

## Problem

The sweep leaves a PR out of the merge queue while it conflicts with one ahead of it (#9584). It held back PR 9619
because of PR 9644, although git merges the two without a conflict. The question was whether the check is wrong.

It is right. The two heads have two merge bases. Git combines them; GitHub takes one. Measured on 2026-12-27, 00:46Z,
against main d07391e1f29, for the open PRs with two or three merge bases whose state GitHub had computed:

| PR | git, all merge bases | git, the merge base of GitHub's API | GitHub |
| --- | --- | --- | --- |
| 9677 | clean | conflict | conflict |
| 9655 | clean | conflict | conflict |
| 9539 | clean | conflict | conflict |

The comment on a held PR said to merge the other PR's head at once. If the two branches started from different commits
of main, that gives the PR the second merge base, and it conflicts again when the other PR lands. PR 9628 had to be
replaced after it followed the advice.

## Implementation Plan

- `scripts/lib/queue-conflicts.mjs`: the check stays; the comment asks to wait for the other PR and then to merge main
  once. The sweep already comments again when the PR conflicts with main, so the owner is told when it is time.
- `docs/ci-policy.md` says the same.

Acceptance: the test of #9584 expects the new advice.

## Result

As planned.
