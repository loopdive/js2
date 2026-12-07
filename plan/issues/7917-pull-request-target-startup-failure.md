---
id: 7917
title: "Every pull_request_target run fails at startup since 2026-12-02: move cla-check, auto-arm-merge and passive-stack-retarget to pull_request"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: critical
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
related: [1660, 1668, 4520, 7526]
---

# #7917 — Move the `pull_request_target` workflows to `pull_request`

## Problem

Since 2026-12-02 22:41 UTC, every run on the `pull_request_target` event has ended in `startup_failure`. That is 100%
of the runs of `cla-check.yml`, `auto-arm-merge.yml` and `passive-stack-retarget.yml`. The last success was run
46987251254 at 22:40:02Z. Every later run checked, for example 47878202473, fails.

The run annotation says: "GitHub restricts `pull_request_target` on public repositories by default. To allow the event
trigger, configure an Actions policy." (https://gh.io/securely-using-pull_request_target#default-policy-for-pull_request_target).
Other events work.

The consequences:

- `cla-check`, a required context, never posts on a PR head, so about 20 PRs cannot queue.
- Merge-when-ready is never armed.
- Stacked children are never retargeted after their parent merges.

**Owner decision (2026-12-07): option 2.** Stop depending on `pull_request_target` and move the three workflows to
`pull_request`. All of this repository's PRs come from branches in the repository, where `pull_request` gets the
requested token permissions and the secrets.

## Implementation Plan

**Security property.** The gate and helper code a job executes always comes from the base branch, never from the PR
head or merge ref. Under `pull_request` the default checkout is the PR merge ref, so every `actions/checkout` in the
three workflows names a base ref explicitly:

- `auto-arm-merge.yml`: `ref: ${{ github.event.pull_request.base.sha }}`. It replaces `github.workflow_sha`, which under
  `pull_request` is the merge commit, that is, PR code.
- `cla-check.yml` and `passive-stack-retarget.yml` keep `ref: ${{ github.event.repository.default_branch }}`. That is
  the trusted base tip, and for cla-check it is required: the signing path pushes `HEAD:<default branch>` and needs the
  tip, not an older base sha. Every PR these jobs act on targets the default branch, or is guarded to it.

The workflow YAML itself is read from the merge ref under `pull_request`. Only a same-repository branch can change it,
and its author already has write access, so this widens nothing for them. A fork PR gets a read-only token and no
secrets under `pull_request`.

**Fork PRs.** Every job that writes or mints a token gets the guard
`github.event.pull_request.head.repo.full_name == github.repository` on its `pull_request` path, so a fork PR is skipped
instead of going red:

- `cla-check`: a fork PR's acceptance runs through the existing `issue_comment` path, which runs in the base context with
  the write token. The contributor posts the agreement phrase as a comment, and the gate records it and posts the
  status. This is documented in the workflow header and in `docs/ci-policy.md`. A fork PR shows `cla-check` as
  expected, not failed, until then.
- `auto-arm-merge` (arm) and `passive-stack-retarget` (retarget, release-pending): skipped for forks. Forks were never
  armed by the trust gate, and a fork cannot be a stacked parent.

**Equivalent triggers.**

- The same `types:` per workflow:
  - cla-check: opened, synchronize, reopened, edited;
  - auto-arm: opened, reopened, ready_for_review, converted_to_draft, labeled, unlabeled;
  - passive: closed, synchronize.
- The same concurrency groups and permissions.
- `issue_comment` and `merge_group` on cla-check are unchanged.
- Every `event_name == 'pull_request_target'` test and `context.eventName === "pull_request_target"` becomes
  `pull_request`.

**Other files.** The comments that describe the trigger:

- `.github/cla/cla-gate.mjs`;
- `scripts/enqueue-green-prs.mjs`, the #4094 discriminator and the #1958a cla-check rerun;
- `scripts/retarget-stacked-pr-children.mjs`;
- `npm-compat-promote.yml`, comment only: it is `workflow_call` and has no `pull_request_target` trigger;
- `docs/ci-policy.md`;
- `tests/issue-4130-npm-compat-refresh-staleness-gate.test.ts`.

**Tests.**

- `tests/issue-7551-job-skip-propagation.test.ts`: cla-check now triggers on `pull_request` itself, so the
  `pull_request_target` fallback goes. The model resolves `github.event.pull_request.head.repo.full_name` to this
  repository, since its PRs are same-repository branches.
- New `tests/issue-7917-no-pull-request-target.test.ts` checks three things:
  - no workflow under `.github/workflows/` triggers on `pull_request_target`;
  - each moved workflow triggers on `pull_request` with its former `types:`;
  - every `actions/checkout` in those three workflows sets `ref:` to the base sha or the default branch, and every job
    that runs on `pull_request` carries the same-repository guard.

**Acceptance.**

- No `pull_request_target` trigger remains.
- The new test fails on main and passes on head.
- `issue-7551` and `issue-4130` stay green.
- Code quality: no new mechanism; the change swaps the trigger and adds guards and explicit refs.
- After merge, the workflows take effect on main only. Confirm then, on a real PR event, that `cla-check` posts and no
  `startup_failure` is recorded.

## Not done here

- **A `hold` label added while the PR has a merge conflict.** GitHub does not run `pull_request` workflows on a PR
  with a merge conflict, so `auto-arm-merge`'s disarm does not fire then. `pull_request_target` did fire. If the PR
  was armed, it stays armed after the conflict is resolved.
  - The sweep (`auto-enqueue`) still honours the label.
  - Closing this gap means adding `synchronize` to the arm workflow's `types:`, so `enforceQueueHold` runs on every
    push. That widens the trigger set, so it is left to a separate decision.
- **Not linted with actionlint.** Downloading the binary was refused in this environment. The YAML parses, and the
  test pins the triggers, refs and guards.
- **After merge.** The workflows take effect on main only. On the first PR event after merge, confirm that
  `cla-check` posts and that no `startup_failure` is recorded.

## Result

Local runs on Node 22.23.5, main `9eccd0b6`:

- `issue-7917` passes 45/45. On main's three workflows it fails 10 of 45.
- `issue-7551` and `issue-4130` pass 53/53.
- No workflow keeps a `pull_request_target` trigger. The remaining mentions are explanatory comments.
