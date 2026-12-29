---
name: dev-self-merge
description: Merge self-check for a green PR. Reads the PR's required-check status from the checks API, outputs MERGE (mark task completed, stand down — server-side auto-enqueue enqueues, #2786) or ESCALATE. Devs do NOT enqueue.
---

# /dev-self-merge \<N\>

> **Devs DO NOT enqueue. On a passing self-check, mark the task completed and
> stand down — the server-side `auto-enqueue.yml` workflow enqueues (#2786).**
> This skill's outcomes are **MERGE** (regression self-check passes → mark the
> task completed and stand down; you do NOT touch the merge queue) or **ESCALATE**
> (to tech lead). The PR is enqueued by the server-side workflow, not by you.
>
> **Why devs no longer enqueue (#2786).** The old model had the dev one-shot
> enqueue when green, with a background CI watcher to do it after stand-down. But
> that watcher is a child of the dev process — it **died with the agent**, so a
> green PR whose dev had stood down **stranded un-enqueued** (#2225, #2247). The
> fix moves enqueue to the one actor that is long-lived and outside agent
> lifecycle: the GitHub Actions workflow. Its `workflow_run`-on-completion trigger
> fires right after the required-check workflows finish, and its grace window is
> now 0 (#2786), so it enqueues every just-green PR within ~one workflow-startup —
> no dependence on any agent surviving. The required checks are `cheap gate
(main-ancestor + lint)`, `merge shard reports`, `quality`, `equivalence-gate`,
`check for test262 regressions` and `cla-check`. Since #7558 only `cla-check`
and the cheap gate really run on the PR; the rest report `skipped` or a green
no-op there and run in full in `merge_group`.
>
> **The merge queue then re-validates on the merged state.** `merge_group` re-runs
> the required checks (the regression-gate #1943 — the hard block), and `auto-park`
> (#2547) labels any PR that fails the merge_group re-run `hold`. The workflow's
> single trailing-add enqueue never loops, so it cannot cause the re-enqueue
> "cancellation churn" (memory `project_merge_queue_requeue_cancels_run`) that
> poll-loop re-adds caused on 2026-06-20.
>
> **Backstops, not the mechanism:** the workflow's ~30-min cron, and the tech
> lead's per-loop open-PR sweep (`docs/agent-handbook.md` "Tech lead discipline") — both catch
> the rare stray the responsive `workflow_run` run misses (e.g. a PR the queue
> dropped on main-advance). Neither is the primary path.
>
> **SECURITY — the workflow's author-trust gate is now load-bearing.** With no
> dev enqueue, the workflow is the single enqueuer; it only enqueues PRs whose
> `authorAssociation` is OWNER/MEMBER/COLLABORATOR. **External contributor PRs**
> are never auto-enqueued — they require a deliberate maintainer enqueue plus a
> green `cla-check`.

## After you open the PR — never poll, start the next task

The PR's own checks take about 2 minutes and repeat what the pre-push hook already ran. Do not wait for them, and run no
`gh run watch`, no `gh pr checks --watch` and no `sleep` loop, in the foreground or in the background.

- **Cloud session** (`subscribe_pr_activity` is among your tools): subscribe to the PR right after you open it.
  Comments, reviews and failed checks then arrive as messages. Success may not, so Step 0 still applies.
- **Anywhere else** nothing tells you. Run Step 0 once, when your next task reaches a natural stop.

Then claim the next task in a fresh worktree. You keep the PR: when a failure arrives, fix it on its branch.

What Step 0 shows, and what to do:

| Outcome                                                     | Action                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **All required checks green + `mergeStateStatus == CLEAN`** | Run Step 0 (the checks-API self-check); on MERGE, mark the task completed and stand down — the server-side workflow enqueues (Step 5, #2786)                                                                                                                            |
| **`UNSTABLE`** (required green, a NON-required check red)   | **Do NOT stand down — `auto-enqueue` skips `UNSTABLE` and the PR strands indefinitely** (#3878, #3904). Re-run the failed job: `gh run rerun <run-id> -R loopdive/js2wasm --failed`. Never enqueue manually                                                                 |
| **Drift** (mergeable_state becomes `BEHIND` while waiting)  | Do NOT re-enqueue. `update-branch`/`auto-refresh-prs` auto-rebases BEHIND PRs and the `auto-enqueue` backstop re-sweeps. A clean fast-forward (`git fetch origin && git merge origin/main && git push`) is optional; never re-enqueue after — the backstop owns re-adds |
| **CI failure** (any required check `FAILURE`)               | Diagnose with full PR context — the agent KNOWS what it changed. Fix locally, `git push`, then follow the PR as above                                                                                                                                                     |

## Step 0 — the merge gate (checks API)

The operative gate, for EVERY PR (src or not):

```bash
gh pr view <N> --json statusCheckRollup,mergeStateStatus,isDraft,labels \
  --jq '{ mergeStateStatus, isDraft,
          labels: [.labels[].name],
          pending: [.statusCheckRollup[] | select(.status != null and .status != "COMPLETED") | .name],
          failed:  [.statusCheckRollup[] | select(.conclusion == "FAILURE" or .conclusion == "failure") | .name] }'
```

- `pending` non-empty → CI still running. Go on with the next task and look again later.
- `failed` non-empty → diagnose with full PR context (you KNOW what you
  changed), fix locally, push, follow the PR as above. ESCALATE to the tech
  lead only for genuine judgment calls (see "What ESCALATE means").
- All required checks green (per `docs/ci-policy.md` §7) + `mergeStateStatus ==
"CLEAN"` + not a draft + no `hold` label → **MERGE**: mark the task completed
  and stand down (Step 5); the server-side workflow enqueues.
- Green checks but `BEHIND`/`BLOCKED` → the Drift row above; never re-enqueue.
- No checks at all (workflow-only / CI-config PR) → **MERGE** — stand down
  (Step 5); the workflow enqueues, or the tech lead admin-merges a CI-only
  change.

> **What a green PR-level run does and does NOT tell you.** On `pull_request`,
> `merge shard reports` and `check for test262 regressions` are DESIGNED green
> no-ops: the heavy test262 shard matrix is merge_group-only (#2519 slim-down;
> #3431 mg matrix; #3448/#3467 per-SHA baseline reuse), so both jobs green-skip
> with `SHARDS_RAN: false` — their logs literally say "shards intentionally
> skipped" / "no merged test262 report to diff". A green PR is NOT evidence
> your PR causes no test262 regressions. The real regression/trap gates (the
> #3467 per-SHA-merge-base diff, the catastrophic guard #1668, the standalone
> floor/net guards #1897/#2097) run in the `merge_group` re-validation on the
> merged state — which is why a fully-green PR can still be auto-parked
> (#2547) with a bot `hold` label. Handle that per "If the queue rejects your
> PR" below.

---

## Step 5 — mark task completed, then stand down (do NOT enqueue)

All criteria passed → result is **MERGE**. **You do NOT enqueue (#2786).** The
server-side `auto-enqueue.yml` workflow is the single enqueuer: its
`workflow_run`-on-completion trigger fires right after the required-check
workflows finish and (grace 0) enqueues your just-green PR within ~one
workflow-startup — without depending on you or any watcher surviving. Trying to
enqueue yourself is the old model that stranded green PRs when the dev's watcher
died on stand-down (#2225, #2247).

So on MERGE: **mark your task completed and stand down. Do not touch the merge
queue at all** — no `enqueuePullRequest`, no `gh pr merge --auto`, no re-enqueue.

Once the workflow enqueues, GitHub will:

1. Place the PR on a temp branch (`gh-readonly-queue/main/pr-<N>-...`)
2. Re-run the required checks (`cheap gate`, `merge shard reports`, `quality` —
   incl. the regression-gate) against the merged state via the `merge_group`
   event
3. Fast-forward main if checks pass; `auto-refresh-prs.yml` then merges
   `origin/main` into every other open PR branch
4. If the `merge_group` re-run fails, `auto-park` (#2547) labels the PR `hold` so
   it can't re-churn the queue — fix it on the branch, remove the label, and the
   workflow re-enqueues

> **Never enqueue or re-enqueue from a dev.** The single trailing-add enqueue is
> the workflow's job; re-enqueue **loops** were the sole cause of the merge-queue
> cancellation churn (every re-add changes queue membership → GitHub rebuilds the
> merge group → CANCELS the in-flight `merge_group` run; ~3.5h on 2026-06-20,
> memory `project_merge_queue_requeue_cancels_run`). The workflow's single
> trailing-add never loops. If a green PR somehow sits un-enqueued (the rare stray
> the responsive run missed), the ~30-min cron and the tech lead's per-loop sweep
> catch it. If something looks genuinely wrong, **escalate to the tech lead**.

**The issue file already carries `status: done`.** Under self-merge there is no
separate post-merge observer who can commit a status flip, and once the queue
lands the PR you cannot make a follow-up commit from `/workspace`. So the
**implementation PR itself sets `status: done` + `completed: <date>`** in the
issue frontmatter when you open it (by merge time it IS done; queue rejections
are rare, and the gate already verified what the queue re-verifies). Do NOT open
the PR at `in-review` and plan a later flip — that is exactly what orphans issues
at `in-review` (see #1602/#1603/#1606).

**On a passing self-check (MERGE), your job for this PR is done — STAND DOWN.**
Do not enqueue, do not wait for the merge, do not re-enqueue. The server-side
workflow takes it from here. Proceed immediately:

1. (Status already `done` in the merged PR — no separate flip needed.)
2. `TaskUpdate taskId=<your-task> status=completed`
3. Remove your worktree: `git worktree remove /workspace/.claude/worktrees/<branch>`
4. **Sync the shared checkout once the queue lands the PR:**
   `bash scripts/sync-workspace-main.sh` — fast-forwards `/workspace` to
   `origin/main` so it never rots behind (it silently fell 135 commits behind
   on 2026-05-29, which made the statusline report a stale sprint). It's a
   no-op on a clean, current tree and refuses to touch a dirty one, so it's
   always safe to run. (Tech lead's auto-merge monitor also runs this; running
   it here too keeps the checkout fresh between monitor passes.)
5. `TaskList` → claim next unowned task (or message tech lead if empty)

> If the queue _rejects_ the PR (rare), the `status: done` you set has not yet
> landed on main, so nothing is orphaned; `auto-park` holds it and you re-fix it
> below.

### If the queue rejects your PR (auto-park labels it `hold`)

GitHub fails the final queue checks if something flipped between your CI run and
the queue's re-run (usually main moved). `auto-park` (#2547) then labels the PR
`hold`. In that case — **the backstop, not you, owns the re-add:**

- The auto-refresh workflow may have already pushed a merge of main into your
  branch — fetch and review
- Diagnose and fix with full PR context (you KNOW what you changed), push
- Re-run this self-check against the new CI run
- If clean, **remove the `hold` label** and let the `auto-enqueue` backstop
  re-sweep it — do **NOT** re-enqueue manually. (Your one-shot enqueue is spent;
  manual re-enqueue loops are exactly what caused the cancellation churn.)
  Escalate to the tech lead if it won't clear.

### Admin direct-merge — tech-lead only

`gh pr merge <N> --merge --admin` (bypassing the queue) is **tech-lead-only**,
used only when the change is workflow-only / CI-only (queue ruleset checks don't
apply), a hotfix bypass is explicitly authorized, or the queue itself is broken
and needs unblocking. **Devs never use this.**

## What ESCALATE means

Post to tech lead via SendMessage with:

- Which criterion failed
- The exact values from the failed check's log
- The PR number

Do not merge. Do not move to the next task. Own the issue until it resolves.
