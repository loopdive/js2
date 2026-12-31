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

Each of the five modules prints in a WASI command what it prints in Node (`tests/issue-9533-node-timers-os.test.ts`, one program with
all of them). 66 members, each alone in its cut library, answer as in the whole one.

`readline` brought all of `fs` through the history of the REPL, which only a program with `onHistoryFileLoaded` can have. Without it a
program that reads lines compiles in 166 instead of 251 s and has 13.7 instead of 17.5 MB (measured on 2026-12-25, four cores).
`new Promise((resolve) => … resolve())` in JavaScript was a compile error (TypeScript's 2810); it is a warning now, as 2554 is.
`performance` as an import brought js2's own `performance.timeOrigin` without its `performance`: `timer-libraries.ts`.

A fresh-context review compared 54 programs with Node. Fixed from it: `timers.promises` and `promisify(setTimeout)`, a
`performance.measure` of a missing mark, `eventLoopUtilization`, the constants of `perf_hooks`, a timer without a reference while only a
global timer keeps the program going.

What is not there, and throws with its name unless noted:

- `os`: what it asks of the system (`hostname`, `homedir`, `uptime`, memory, users); `os.tmpdir()` does not see `TMPDIR`.
- `async_hooks`: the hooks of `createHook`, most of `asyncWrapProviders` (without an error); `triggerAsyncId()` at the top level is 1 instead of 0.
- `perf_hooks`: `createHistogram`, `monitorEventLoopDelay`, the `detail` of a mark (it needs `structuredClone`). The numbers of
  `nodeTiming.uvMetricsInfo` and the idle time are 0. `performance.dispatchEvent` does not take js2's global `Event`.
- Errors whose message shows a value with `internal/util/inspect` where the program does not otherwise have it
  (`os.setPriority(0, 100)`).
