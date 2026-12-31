---
id: 8568
title: "The workflow that retargets stacked PRs fails with 403 when it sets its label"
status: done
sprint: Backlog
created: 2026-12-22
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ci
goal: ci-hardening
related: [7917, 3886]
---

# The workflow that retargets stacked PRs fails with 403 when it sets its label

## Problem

After #8453 was merged on 2026-12-22, `passive-stack-retarget.yml` should have moved its two children to `main`. Both failed
([run 51077598964](https://github.com/loopdive/js2/actions/runs/51077598964)):

```
GitHub API POST repos/loopdive/js2/issues/8461/labels failed (403): Resource not accessible by integration
GitHub API POST repos/loopdive/js2/issues/8486/labels failed (403): Resource not accessible by integration
```

Both PRs stayed on the merged branch, with all checks green, so the queue would never have taken them. They were moved by
hand. The runs around it are green, but a parent without children has nothing to label, so they say nothing about this.

## Cause

The label is set with `GITHUB_TOKEN` (`HOLD_TOKEN`), and the workflow gives it `contents: read` and `issues: write`. A label on
a pull request probably needs `pull-requests: write`. #7917 moved the workflow from `pull_request_target` to `pull_request`
shortly before; whether it worked until then has not been checked.

## Implementation Plan

- Confirm the missing permission, then grant exactly that one, or set the label with the App token that already has it. Keep
  the security notes at the top of the workflow true.
- Let the self-check fail if the workflow lacks a permission that the script needs.
- List open PRs whose base is a merged branch, and move those that are left.

Done when a merged parent moves a child without help.

## Result

Two faults. Of the seven failed runs from 2026-12-29 to 2026-12-31, four ended in the 403 and three in the second one.

1. **Permission.** The workflow now also grants `pull-requests: write`. `auto-park-merge-group-failures.yml` labels PRs with
   `GITHUB_TOKEN` through the same endpoint and has both permissions. The App token was not used instead, because the job
   `release-pending`, which takes the label off, has none, and minting one there would hand the App's key to a second job.
2. **A parent that moved on.** The script demanded that the child's base SHA equal the parent's merged head. GitHub does not
   move that SHA when the parent advances, and the queue's refresh merges main into every parent that falls behind, so a
   refreshed parent always lost its children (10277, 10389, 10400). The script now demands that this base SHA is an
   ancestor of both the parent's merged head and the child's head. All three cases satisfy that; a reused branch name and a
   parent landed by squash are still refused, as the self-check shows.

- `tests/issue-7917-no-pull-request-target.test.ts` fails if a permission goes, `--self-check` covers the second fault.
- Moved by hand on 2026-12-31: 10402, 10400, 10389, 10371 and 10368, whose parents had landed hours before.
- A PR cannot test the permission, because only the `closed` event of a merged parent uses it. The next stack that lands is
  the proof.
