---
id: 9177
title: "The IR path is the default of `compile` and the command line"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: feature
area: api
language_feature: n/a
goal: ir-full-coverage
sprint: current
parent: 8896
related: [8980, 9142, 8896, 9157]
loc-budget-allow:
  # 2026-12-25 (#9177): choosing the path in the four entry points, and the help and note of the command line.
  - src/index.ts
  - src/cli.ts
  - src/checker/index.ts
---

# #9177 — The IR path is the default

## Decision

Project lead, 2026-12-24 23:09 UTC: the IR path becomes the default now, for the next release after 0.72.0, although about
1,300 test262 files pass only on the direct path. Size and compile time do not block it (23:00 UTC). This goes before step 1 of #8896; deleting the direct path is
not part of it.

2026-12-25 04:31 UTC, on a first version that sent such programs to the direct path by itself: "No rather say it's not
supported yet and how to switch to the legacy code than silently fallback". So the direct path runs only for who asks.

## Implementation Plan

- **Which path:** `ir: false` is the direct one, anything else the IR path. What a request needs and that path does not
  have is an error, with its place in the source and how to get the legacy compiler. `ir: true` keeps its meaning from
  #8980 for a need of the program: a warning, and that code throws when it is reached.
- **What counts as a need** is asked before the compile: options (`options.ts`, #9142), the target, and what the checked
  program takes from its host (`program-needs.ts`): the page, timers, `declare`d functions, modules outside the program,
  exports that carry no data. Who ports one removes it there, with its row in the test, `docs/cli.md` and `CHANGELOG.md`.
- **One place decides:** `onChosenPath` in `src/index.ts`, for all four entry points. `compileFiles` and `compileProject`
  share the reading of the project (`resolveProject`).
- **Who used the fallback names the direct path now:** the WASI examples and docs (`--no-ir`), the linked providers
  (`src/temporal-provider.ts`, `src/test262-harness-provider.ts`). `website/getting-started` describes the published
  release, whose command line has no `--no-ir`: it gets the flag with the next release.
- **The repository's own tools** that measure the direct path import `scripts/lib/direct-path.mjs`, and vitest sets
  `JS2WASM_DEFAULT_PATH=direct`: a test that names no path still tests what it was written for. The playground says
  `ir: false` until its examples run (thread of #8053).

## What gets worse

| What | Measured |
|---|---|
| test262 files only the direct path passes, without Temporal | 1,229: the direct path's baseline of 2026-12-24 18:56 UTC against CI's rows of the IR path at 3c14229846 (23:52 UTC). A sample at cbb0964c gave about 1,300 |
| of these: a text run by `eval` / `Function` | 145 of 254 |
| a second realm | 59 of 254 |
| single cases | 50 of 254 |
| optimized size, nine playground programs | 3.2 times the direct path |
| compile time, the same programs | 2.4 times |
| speed, `-O3`: `Float64Array` loop / recursive `fib(32)` / string building | 1,741 / 72 / 80 ms, direct path 95 / 18.5 / 29 ms |

Temporal is not in these numbers: a program that names it needs `ir: false`.

## Result

`tests/issue-9177-ir-path-default.test.ts` compares the default with both named paths for every entry point, and checks
the error of each option and each need, its place, and programs that only look as if they had one.

A generator declared at the top of a module throws on the IR path until #9042 (PR 8955) is on main: `moduleGenerators` in
`src/ir-option/program-needs.ts` refuses it, and #9042 deletes that.
