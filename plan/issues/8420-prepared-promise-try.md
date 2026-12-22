---
id: 8420
title: "Prepared IR path: Promise.try"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8091, 8096]
---

# #8420 — Promise.try

## Problem

`Promise.try` (ES2025, §27.2.4.8) has a catalog row without an algorithm: reading it is a compile error and calling it
through a value the run-time abort. By `prepared-census.mts --harness real` on main `23f541439f`, 2026-12-22, none of its
12 files passes; 10 stop there, 1 at `class extends Promise` (#8167) and 1 at a free `eval`.

## Implementation Plan

`src/ir/program/dynamic-promise-statics.ts`, beside `reject`: NewPromiseCapability of `this`, then one `attempt` around the
callback's call that resolves or rejects the capability. The call takes the site's own arguments, or the caller's argument
vector from its second element on (`callSpliced`, as Function.prototype.call does), so any number of them is passed.

Review, 2026-12-22: only the callback's Call is the completion. `resolve` ran inside the same `attempt`, so its throw called
`reject` too. The reaction job already records which function settles and calls it afterwards; that step is now
`settlement` (`dynamic-promise-jobs.ts`), which both use.

**Code quality.** One function over existing steps; no new contract.

## Acceptance criteria

- The time of the call, its arguments and `this`, both settlements and the TypeErrors agree with node.
- No pass lost on at least 300 related files.

## Result

2026-12-22, base main `c5609537b1`. Official runner (`TEST262_COMPILER_PATH=ir`, standalone): 0 → 7 of the 12 files, 65 of
65 related files pass. Census: 526 of 526 passing Promise files stay. A program that holds Promise grows by 42 bytes, the
name string of the new function; others keep theirs.

Remaining: 3 files stop at an own-property lookup on the global object (`asyncHelpers.js`, #8414), 1 at `eval` as a value,
1 at `class extends Promise` (#8167).
