---
id: 8641
title: "issue-tests.yml repeats the root suite on every push"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [3008, 8546]
---

# #8641: issue-tests.yml repeats the root suite on every push

## Problem

`ci.yml`'s `root-suite` runs the root test files after merges. `issue-tests.yml` runs the same files on push again, six
runners at a time. On 2026-12-22 its push run from 14:50 UTC was still in progress at 17:18, and the six push runs after
it were cancelled while waiting (Actions API).

## Implementation Plan

Remove the push trigger. The 6-hourly schedule and the manual start stay, and with them the per-test baseline in
`js2wasm-baselines`. A PR of its own, split from #8546, because a change to this file starts its suite on the PR.

Acceptance: `issue-tests.yml` has no push trigger; actionlint reports nothing.
