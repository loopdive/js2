# Session Start Checklist (Tech Lead)

**Read this at the beginning of every session.**

## Effort level

0. [ ] Set `/effort max` — tech lead must use maximum reasoning effort

## Environment check

1. [ ] `pwd` — must be `/workspace`. **If in a worktree (`/workspace/.claude/worktrees/...`), stop and start a new session from `/workspace` before proceeding or spawning background jobs.**
2. [ ] `git branch --show-current` — must be `main`
3. [ ] `git status` — working tree should be clean. If dirty, review changes before proceeding.
4. [ ] `git stash list` — should be empty. If not, investigate what's stashed and why.
5. [ ] `free -m` — check available RAM. Need ~4GB free before spawning agents.

## Orphan check

6. [ ] `ls .claude/worktrees/ 2>/dev/null` — check for leftover worktrees from previous sessions
7. [ ] For each worktree: `git -C <wt> diff --stat` and `git -C <wt> log --oneline main..HEAD` — check for unmerged/uncommitted work
8. [ ] `ps aux | grep -E 'tsx|vitest|node.*agent' | grep -v grep` — check for zombie processes
9. [ ] Kill zombies, clean up merged worktrees, save any unmerged work to issue files

## State check

0. [ ] Read [`plan/STRATEGY.md`](../STRATEGY.md) and the board (description of PR #8775); write your row before you start

10. [ ] Read `MEMORY.md` — check for stale entries, update if needed
    - Cloud session that leads the team: subscribe to the main-red alarm, PR 10177 (`subscribe_pr_activity`), unless
      another session holds it. How to handle one: `docs/ci-policy.md`, "When main turns red".
11. [ ] Read `plan/log/dependency-graph.md` — check what's ready to work on
12. [ ] Check `plan/issues/` for any issues with `status: suspended` — these have unfinished work
13. [ ] Read last session's notes in `project_next_session.md` memory file

## Events instead of watchers

14. [ ] Start no poller. In a cloud session, subscribe (`subscribe_pr_activity`) to each open PR you own; elsewhere list the open PRs once.
15. [ ] `npm run issues:pr-status` — one pass that sets `status: done` for `in-review` issues whose linked PRs have merged.

## Before starting a new sprint

16. [ ] **Check previous sprint is fully closed** — run the deterministic check:
   ```bash
   node scripts/check-sprint-closed.mjs <N-1>
   ```
   Must exit 0 (all ✅) before starting a new sprint. If it exits 1, run `/sprint-wrap-up` and fix the failing items, then re-run the check.

17. [ ] **Review stale/orphaned work**: check for unmerged branches, old worktrees, suspended issues, stale tasks. Report to user and ask before cleaning up.
   - Unmerged branches: `git branch | grep -v main`
   - Orphan worktrees: `git worktree list`
   - Suspended issues: `grep -l "status: suspended" plan/issues/*.md`
   - Stale task list: check if previous sprint's tasks are resolved
18. [ ] **Smoke-test candidate issues**: for each issue you plan to dispatch, compile 1-2 sample test files from the issue description against current main. If they pass, close the issue — it's already fixed.
19. [ ] Shut down all dev agents before running final test262 with multiple forks
