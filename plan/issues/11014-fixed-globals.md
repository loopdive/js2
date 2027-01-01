---
id: 11014
title: "A global that no code of the program can change is looked up once"
status: blocked
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: globals
goal: performance
sprint: current
related: [9257, 8955, 11015]
assignee: "ttraenkler/blood-speed"
layer-budget-allow-middle:
  count: 23
  reason: "2027-01-01: a third kind of place with a home (site-homes.ts) and the question whether the program keeps a global"
layer-budget-allow-built-ins:
  count: 4
  reason: "2027-01-01: the read of a global name asks its home first"
---

# A global that no code of the program can change is looked up once

Paused on 2027-01-01 by the project lead with all work but React and the slim-down. The code is complete on branch
`claude/fixed-globals`; what is left stands at the end.

## Problem

`performance.now()` cost 224 ns in a native program, the system's clock itself 21 ns (Xeon 2.3 GHz, 2027-01-01, main
75ac40911e). Each call searched the global object for the text "performance" twice: once for whether it is there, once for the
value. The benchmark https://github.com/bebuu-998/rust-vs-blood-dijkstra takes the time once per node and spent more than half
of its time there.

## Implementation Plan

General rule: a name that a library defines on the global object before the program runs, and that no code of the program can
change or remove, has one value. The program looks it up once.

- The object flow knows already whether the program can change a global (`outside.mayChangeGlobal`);
  `programObjectFacts` hands that on as `keepsGlobal`.
- `site-homes.ts` holds values that a place in the source keeps from its first run on. A name is a third kind of such a place.
  All reads of it share one home.
- Removed duplicate: `heldValue` is the one form of "what the home holds, or make it", for template objects too.

Acceptance: the same answers after every way to change the global; one lookup where nothing changes it.

## Result so far

| | before | after |
| --- | --- | --- |
| `performance.now()` in a loop, native | 224 ns | 40 ns |

`tests/issue-11014-fixed-globals.test.ts`: 12 tests pass. The five test files on templates, timers, the clock and old scripts
pass (82 tests). Typecheck passes.

## Left to do

- Review with fresh context, also on whether the rule can be more general.
- `globalThis.performance` as a member still searches each time, and so does a program without a module initializer.
- `pnpm run check:speed`, a sample of test262.
