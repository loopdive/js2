---
id: 10159
title: "Give the website build more than 4 GB of memory"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: tooling
goal: developer-experience
related: [9870]
---

## Problem

The website has not been published since 2026-12-27 11:34 UTC. With PR 9870 on
main the missing `createHash` no longer stops the build, but the next deploy
(run 52124949861, main 95f5e2ddc) ends in `vite build` with "JavaScript heap out
of memory" at Node's default limit of 4 GB.

## Implementation Plan

`build:playground` in `package.json` starts Vite through `node` with
`--max-old-space-size=8192`. Every caller (`scripts/run-pages-build.mjs`,
`upload`) uses this script, so nothing else changes. The runner has 16 GB.

Not part of this issue: why the bundle needs that much.

## Acceptance criteria

- `pnpm run build:playground` finishes on main.
- The next deploy of the website succeeds.

## Result

On main 95f5e2ddc, 4 cores, Node 25.9.0, the build finishes in 131 s and its
process takes 6.3 GB at its peak. `tests/issue-10159-website-build-memory.test.ts`
checks the limit.
