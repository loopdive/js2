---
id: 9489
title: "Speed, modules, eval and web: 26 open PRs in one queue entry"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: infrastructure
area: ir
goal: ir-full-coverage
sprint: current
related: [9420, 9423, 9434, 9438, 9440, 9443, 9483]
---

# Speed, modules, eval and web: 26 open PRs in one queue entry

## Problem

Six trains wait behind the one of #9434: speed (#9423), modules (#9420), eval (#9440) and web (#9438, #9443, with the playground's timers of
#9483). They change the same files, so each one that lands makes the others conflict, and each costs a queue entry of its own.

## Implementation Plan

- Merge the heads of the trains unchanged into one branch on top of #9434 and resolve in the merge commits.
- Where two trains bring a mechanism for the same question, one stays: a single record of what the program does with the global object, a single
  parse of the dynamic code texts, a single list of the libraries behind global names.
- Acceptance: every changed root test file passes on the merged state, no source file or function exceeds its budget, and none of the contained
  heads is missing.

## Result

| Train | Pull requests |
| --- | --- |
| speed (#9423) | 9071, 9133, 9226, 9233, 9242, 9246 |
| modules (#9420) | 9087, 9109 (with 8918, 8955), 9230 (with 9191, 9217) |
| eval (#9440) | 9076, 9124, 9175, 9244 (with 9203) |
| web 2 (#9438) | 9162, 9220, 9243 |
| web 3 (#9443) | 9157, 9207, 9222, 9228, 9229 |

Resolutions between the trains:

- `src/ir/realm-library/demand.ts`: the web train's `GlobalObjectUse` also answers eval's questions (large libraries, objects handed to instance
  tests); `holdsGlobalObjectIn(files)` is the one walk.
- `src/compiler/realm-library-supply.ts`: a dynamic text is parsed once (`parsedDynamicCode`) and says whether it is composed.
- The library list (`GLOBAL_LIBRARIES`) of the web train replaces the eval train's single timer library.
- `intl-services.ts` and its test go: `Intl` runs inside the program now (#8873).
- The copies of a second realm (#8781) compare held objects with `isHeldObject`, like the rest of the trains.
