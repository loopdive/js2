---
id: 9533
title: "`timers`, `os`, `readline`, `perf_hooks` and `async_hooks` of Node in a program"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9511, 9540]
related: [9405, 9468]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9533: five more modules of Node

## Problem

`timers`, `timers/promises`, `os`, `readline`, `readline/promises`, `perf_hooks` and `async_hooks` load on js2's bindings since #9405, but no
program could import them.

## Implementation Plan

- `shipped-modules.ts`: name them.
- `async_hooks` needs the context that #9540 carries through promises.
- `library-text.ts`: the functions of `timers/promises` listen to a signal, which needs `internal/event_target`; it comes in a
  program that has the word `signal` (`FIRST_USE_OF`).

Acceptance: a program with each module prints on js2 what it prints in Node; each member alone in its cut library answers as in the
whole one. Quality: tables only.

## Result

RESULT

What is not there: what `os` asks of the system (`hostname`, `homedir`, `uptime`, memory, users) and the hooks of `createHook`, which
throw with their names.
