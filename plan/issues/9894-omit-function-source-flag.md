---
id: 9894
title: "The command line cannot leave out the source text of functions"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: cli
goal: performance
related: [8853]
loc-budget-allow:
  # 2026-12-27: the flag, its help text and its place among the options.
  - src/cli.ts
---

# #9894: `--omit-function-source`

The project lead asked for it on 2026-12-27: store the source of functions only if something can ask for it, and a flag
that drops it when the user knows that nothing needs it.

- The first part exists (#8853, slice 2): a program that holds no code that can convert a function to a string has no
  texts. Many programs hold a `String(value)` of any value, Acorn among them, so theirs stay.
- For the second part `compile` has the option `omitFunctionSource`. The command line had none, because it compiled on the
  direct path by default when the option was made. The IR path is the default since #9177.

## Implementation Plan

`src/cli.ts` forwards `--omit-function-source` like its neighbours. No change to the compiler. `docs/cli.md` says what a
program loses, `CLAUDE.md` lists the flag.

Acceptance: a program compiled by the command line with the flag answers `function () { [native code] }`; without the flag
nothing changes.

Test: `tests/issue-8853-function-source-demand.test.ts`.
