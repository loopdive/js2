---
name: test-and-merge
description: Dev self-merge pipeline — merge main into branch, equiv tests, open the PR, stand down via /dev-self-merge. Run by devs, not a separate tester agent.
---

# Test and Merge Pipeline

**Devs run this themselves after implementing a fix.** There is no separate tester agent — CI handles test262, and the server enqueues the PR when its checks pass.

## Step 1: Merge main into branch

```bash
cd /workspace/.claude/worktrees/<branch>
git fetch origin && git merge origin/main
```

- **Clean merge**: proceed
- **Conflicts in `dashboard/`, `plan/`, `public/`**: `git checkout --theirs <file>`, then `pnpm run build:planning-artifacts`
- **Conflicts in `src/**/*.ts`**: create `[CONFLICT]` task in TaskList for senior-developer. STOP.

## Step 2: Run equivalence tests

```bash
npm test -- tests/equivalence.test.ts
```

All equivalence tests must pass. Any new failure = regression, fix before pushing.

## Step 3: Push and open PR

```bash
git push origin <branch>
gh pr create --base main --title "fix(#N): <description>" --body "..."
```

## Step 4: Follow the PR without polling

Subscribe to the PR where `subscribe_pr_activity` is available, and start the next task. The rest is in
`/dev-self-merge`, "After you open the PR".

## Step 5: Self-check via /dev-self-merge

Run `/dev-self-merge <N>` — outputs MERGE or ESCALATE.

- **MERGE**: stand down. The server enqueues the PR; agents never enqueue or merge
- **ESCALATE**: message tech lead with criterion, values, PR number

## Step 6: Clean up

1. `git worktree remove /workspace/.claude/worktrees/<branch>`
2. `TaskUpdate(status: completed)`
3. `TaskList` → claim next task, or shut down if queue is empty
