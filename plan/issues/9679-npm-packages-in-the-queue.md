---
id: 9679
title: "The merge queue stops a PR that breaks a popular npm package"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: npm-library-support
related: [8906, 9185, 9322]
---

# #9679: the merge queue stops a PR that breaks a popular npm package

## Problem

No required check compiles an npm package on the IR path. PR 9356 would have landed although is-regex, react and qs no
longer compiled with it and packages that name `process` took minutes longer. The daily run over all packages (#9185)
finds such a loss only after it is on main.

## Implementation Plan

- `scripts/npm-corpus/guard.jsonl`: the rows of 12 packages from a run of `run.mts`, the slowest first. They are the
  expected state, not the wanted one: a call that does not work yet may stay so.
- `run.mts --guard`: measures the packages of the compared run afresh. Each gets three times its compile time there plus
  a minute, so a package that became much slower counts as one without a program.
- `--compare` also lists packages that had a program and have none (`lostPrograms`). is-regex and react compile but give
  no right call today, so the calls alone would not show their loss. The daily run gets this as well.
- `quality-lane (npm)` in the queue, only for a changed compiler or corpus. The step that decides this for `speed` now
  serves both lanes, by the paths each names in the matrix.
- Left out: lodash and yaml, which took more than 90 s with four compiles at once.

Quality criterion: no second runner, pool or comparison; the guard is an option of the corpus script.

## Result

Measured on 2026-12-26 on main 4e2d6133cb, 4 cores, 4 jobs: 3 min 43 s, nothing lost.
A reference that claims a program for zod, which is refused, makes the run fail and names the reason.
Against PR 9356 at 0297ce6c3d the run fails after 6 min 36 s: react, qs and is-regex have no program ("Maximum call
stack size exceeded"), semver runs into its limit. These are the losses that no queue check saw.
