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

**The YAML is not base code (review finding 4, accepted).** Under `pull_request`, the workflow YAML and its inline
scripts (cla-check's `github-script`, auto-arm's bash routing) come from the PR's merge commit. So a same-repository
PR can edit its own gate. That is no escalation: a same-repository author can already push a `push` workflow that reads
the same token and secrets. The comments say this plainly.

**Open decision: same-repository CLA rests on trust (RV, comment 7490915182).**

- For a same-repository PR, the CLA check now rests on trust. A write-access outside collaborator could edit
  `cla-check.yml` to pass.
- The `merge_group` re-check does not catch that, because it runs the same edited YAML.
- The only mitigation that holds is CODEOWNERS plus a ruleset `pull_request` rule with `require_code_owner_review`,
  scoped to `.github/workflows/**` and `.github/cla/**`.
- That is the owner's decision; the lead has asked for it. **Residual risk accepted until decided.** Nothing is added
  for it in this PR.

**Fork PRs (review finding 1: 19 of 63 open PRs come from the team fork `ttraenkler/js2`).** On `pull_request` a fork
gets a read-only token and no secrets.

- `cla-check` **runs for forks, read-only**, because a skipped required check counts as passing.
  - `readOnly` is a `pull_request` event whose head repository is not this one.
  - On that path the gate verifies only: an exempt or already-signed author passes, and anyone else fails with
    instructions.
  - It posts no commit status, records no signature and posts no comment.
  - The verdict is the job's own check run. Its name is the job id, `cla-check`, which is the required context; this
    is verified on the PR head, where the run appears as `cla-check`.
  - Recording stays on `issue_comment`, which runs in the base context with the write token. When that path reaches
    success, it re-runs the PR's latest failed `pull_request` verify run (`actions: write`), which then finds the
    signature and turns green.
- `auto-arm-merge` and `passive-stack-retarget` need secrets, so their jobs carry the guard
  `github.event.pull_request.head.repo.full_name == github.repository`.
  - A fork PR is not armed. The auto-enqueue sweep, which honours hold labels, still enqueues it.
  - `retarget-stacked-pr-children.mjs` already refuses a fork child (`assertExactChildBase`) before it takes the
    `stack-retarget-pending` label. A new self-check case pins this (review finding 3). So no label waits on a
    `release-pending` run that a fork cannot get.

**Equivalent triggers.**

- The same `types:` per workflow:
  - cla-check: opened, synchronize, reopened, edited;
  - auto-arm: opened, reopened, ready_for_review, converted_to_draft, labeled, unlabeled, plus `synchronize` (lead
    decision). GitHub runs no `pull_request` workflow while a PR has a merge conflict, so a `hold` added then fires no
    `labeled` run. The push that resolves the conflict now re-runs `enforceQueueHold`, which disarms the held PR
    before native auto-merge can enqueue it. Without a hold, the push re-arms, which is a no-op on an armed PR.
    **Accepted side effect (review finding 5):** a push also re-arms a PR that a human disarmed without a hold label.
    `hold` is the sanctioned way to stop a PR;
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

- `tests/issue-7551-job-skip-propagation.test.ts`:
  - cla-check triggers on `pull_request` itself, so the `pull_request_target` fallback goes;
  - the model takes the head repository as a parameter, and cla-check must run for both a same-repository and a fork
    PR (review finding 2).
- New `tests/issue-7917-no-pull-request-target.test.ts` checks:
  - no workflow triggers on `pull_request_target`;
  - each moved workflow keeps its former `types:`;
  - every checkout names a base ref;
  - cla-check's job never skips a fork;
  - the other jobs carry the guard;
  - the read-only path writes nothing and the `issue_comment` path re-runs the verify run.
- `retarget-stacked-pr-children.mjs --self-check`: a fork child is refused before it is labelled.

**Acceptance.**

- No `pull_request_target` trigger remains.
- The new test fails on main and passes on head.
- `issue-7551` and `issue-4130` stay green.
- Code quality: no new mechanism; the change swaps the trigger and adds guards and explicit refs.
- After merge, the workflows take effect on main only. Confirm then, on a real PR event, that `cla-check` posts and no
  `startup_failure` is recorded.

## Not done here

- **Not linted with actionlint.** Downloading the binary was refused in this environment. The YAML parses, and the
  test pins the triggers, refs and guards.
- **After merge.** The workflows take effect on main only. On the first PR event after merge, confirm that
  `cla-check` posts and that no `startup_failure` is recorded.

## Result

Local runs on Node 22.23.5, main `9eccd0b6`:

- `issue-7917`, `issue-7551` and `issue-3878` pass 81/81, and `issue-4130` passes.
- The retarget self-check passes.
- On main's three workflows, `issue-7917` fails 10 rows.
- With the earlier fork-skipping `cla-check` (`4770a40a`), three rows fail: 7917's "runs every job for a fork PR" and
  "verifies read-only", and 7551's fork model.
- No workflow keeps a `pull_request_target` trigger. The remaining mentions are explanatory comments.
- Live on this PR before merge: its own `pull_request` runs of `CLA Check` posted `cla-check` = success on `f0e6d1b7`.
