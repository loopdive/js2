---
id: 7937
title: "CI: pin third-party actions by commit SHA in workflows that hold publish or write credentials"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: tooling
language_feature: n/a
goal: ci-hardening
parent: 7936
---

# #7937 — pin third-party actions in privileged workflows

## Problem

Every action in `.github/workflows/` is referenced by a movable tag
(`actions/checkout@v5`, `pnpm/action-setup@v4`, `oven-sh/setup-bun@v2`, …;
`grep -ho "uses: [^ ]*" .github/workflows/*.yml | sort | uniq -c`, 2026-12-09).
A tag can be re-pointed by whoever controls the action's repository, so a
compromised action runs with the job's credentials.

That matters most where the job holds credentials:

- `publish-npm.yml` grants `id-token: write` (npm provenance and JSR OIDC) and
  runs `pnpm/action-setup@v4` (third party, not GitHub-owned) in the same job
  that runs `npm publish --provenance`. A malicious tag could publish a
  tampered `@loopdive/js2` that still carries a valid provenance statement.
- `auto-enqueue.yml`, `approve-fork-runs.yml`, `auto-arm-merge.yml`,
  `cla-check.yml` run with `contents: write` / `actions: write` and, for two of
  them, the `AUTO_ENQUEUE_TOKEN` PAT.
- `.github/actions/setup-node-pnpm/action.yml` (used 32 times) wraps
  `pnpm/action-setup`, so every job using it inherits the risk.

## Implementation Plan

1. Pin every non-`actions/*` action to a full commit SHA with the tag as a
   comment (`pnpm/action-setup@<sha> # v4.x`), starting with `publish-npm.yml`
   and `setup-node-pnpm/action.yml`.
2. Pin `actions/*` too in the jobs that hold `id-token: write`, the PAT, or
   `contents: write`.
3. Add `.github/dependabot.yml` with the `github-actions` ecosystem so pinned
   SHAs keep getting updates.
4. Add a cheap check (extend an existing CI lint script, not a new workflow)
   that fails when a privileged workflow uses an unpinned third-party action.
5. Consider a separate GitHub environment with required reviewers for the
   publish jobs, so a tag push alone cannot publish.

## Acceptance criteria

- No third-party action in a workflow with `id-token: write`, a PAT or write
  permissions is referenced by tag.
- Dependabot opens update PRs for actions.
- The check fails on a deliberately unpinned action in a test fixture.
