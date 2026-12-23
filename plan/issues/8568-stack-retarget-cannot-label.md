---
id: 8568
title: "The workflow that retargets stacked PRs fails with 403 when it sets its label"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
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
