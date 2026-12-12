---
id: 7938
title: "Playground dev server: fix path-containment checks and the dead issue-patch fast path in the Vite plugins"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: low
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: website
language_feature: n/a
goal: maintainability
parent: 7936
---

# #7938 — playground dev server hardening

Dev-server only (`pnpm` playground / dashboard), not the published site, so
the impact is low. Worth fixing because the dev server is started by every
agent session and `vite.config.ts` sets `server.fs.allow: [".."]` (whole repo).

## Findings

1. **Prefix check without a separator.**
   `website/playground/vite-plugin-test262.ts` (`/benchmarks/` and `/test262/`
   handler) checks `filePath.startsWith(projectRoot)`. A sibling directory
   such as `<projectRoot>-old/` passes. It also calls `existsSync(publicPath)`
   before the containment check, so it probes arbitrary paths. The
   `/api/test262-file` handler does it better (normalise, check, `realpathSync`,
   check again) but has the same missing separator.
2. **Dead fast path.** `patchIssueInData()` in `vite-plugin-dashboard.ts`
   matches `plan/issues/(ready|blocked|done|…)/<id>.md`, the layout retired
   by #1616. With the flat layout it never matches, so every change takes the
   full regeneration path. Either delete it or match `plan/issues/<id>-<slug>.md`.
3. Its `bucketMap` still accepts `in_progress`, which #6799 removed from the
   status vocabulary.

## Implementation Plan

- One helper `resolveInside(base, requested)` in the playground plugins:
  `path.relative(base, resolved)` must not start with `..` and must not be
  absolute; resolve symlinks before the check. Use it in both handlers.
- Replace the regex in `patchIssueInData` with the flat layout or remove the
  function; read statuses from `scripts/lib/issue-status-schema.mjs`.
- Small unit test for `resolveInside` (sibling-prefix, `..`, symlink cases).

## Acceptance criteria

- Requests for `/benchmarks/../../<sibling>-x/file` and a symlink out of
  `test262/` return 403.
- Editing an issue file updates the dashboard without a full regeneration
  (or the dead code is gone).
