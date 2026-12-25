---
id: 9419
title: "Land the open pull requests on built-ins in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8801, 8868]
func-budget-allow:
  # 2026-12-25: each pull request adds one or two facts to the survey. The realm read and the split fact lists moved
  # out or together (20 lines less); the rest of the growth is the sum of the contained pull requests.
  - src/ir/objects/source-plain-objects.ts::programObjects
---

# #9419: land the open pull requests on built-ins in one merge-queue entry

## Problem

The open pull requests on built-ins conflict with main or with each other, mostly in the survey of a program's objects
(`programObjects`). One at a time, each landing sends the others back for a merge.

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into one branch and resolve each conflict in its merge commit.
- Acceptance: typecheck, the ratchets and every root test file the branch changes pass on the final state, and a sample
  of test262 files of the touched area loses nothing against main on the IR path.
