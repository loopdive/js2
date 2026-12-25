---
id: 9476
title: "Every compile reports what is not proven, which constructs are slow and where the time goes"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler, cli, website
language_feature: n/a
goal: performance
related: [9184, 9355, 9462, 8838, 9177]
# 2026-12-25: the public option and result field of this feature belong to the two public interfaces in this file.
loc-budget-allow:
  - src/index.ts
origin: "Project lead, 2026-12-25: build an analysis into the compiler by default that tells the author of a program what cannot be proven, which constructs are slow and where the bottlenecks are, one report per package or compile, shown on the website"
---

# #9476 — A performance report for every compile

## Problem

`annotate:ir --slow` (#9184, #9355) found the places that decide at run time, but
only in this repository, for one file of JavaScript, and sorted by a guess of
loop depth. A user of the compiler never saw it.

## Implementation Plan

Target structure, all analysis pure and on the final IR:

| Module | Concern |
| --- | --- |
| `src/ir/text/slow-work.ts` | what each run-time helper does, in words, and its rough cost |
| `src/ir/text/slow-causes.ts` | which value has no proven type, in the words of the source |
| `src/ir/text/estimated-runs.ts` | how often a function runs, from loops and calls |
| `src/ir/text/source-units.ts` | which source function an IR function was written as (shared with `annotate-program.ts`) |
| `src/ir/text/slow-spots.ts` | puts the above together per source function |
| `src/ir/text/performance-report.ts` | the report as data |
| `src/ir/text/measured-time.ts` | adds the times of a V8 CPU profile |
| `src/ir/text/format-performance-report.ts` | the report as text |
| `src/compiler/program-performance-report.ts` | only the caller's files, at the caller's lines |
| `src/cli-performance-report.ts` | the file beside the module, and `explain` |

It reuses the lowering trace that source maps already record, `strongComponents`,
and the #9184 tables, and removes the second printer of `annotate:ir --slow`.

Acceptance: on by default in `compile` and the command line; can be turned off;
the module has the same bytes either way; TypeScript lines are those of the
author's file; the packages of `/packages/` show their reports with measured
times; code quality: one concern per module, no second copy of the tables or of
the call protocol of the package modules.

## Result

- `CompileResult.performanceReport` by default (`performanceReport: false` turns
  it off), `<name>.performance.json` beside the module, `js2wasm explain` as text
  or JSON, `--cpu-profile` for the times of a real run.
- `/packages/` shows, for each of the nine packages, where the time of its
  examples goes, what is decided at run time there, and what has no proven type.
  `scripts/package-modules/build.mts --reports-only` writes only the reports.

### Measured on 2026-12-25, branch base 89807192de

Same bytes with and without the report: uuid and acorn, two pairs each. Compile
time 7.7 against 7.8 s and 31.0 against 31.8 s. The analysis itself takes
0.4 s for acorn and 0.6 s for semver.

**The estimate does not find the bottlenecks of a large package.** Share of the
measured time (V8 CPU profile without V8's inlining) in the ten functions that
the estimate puts first, against the ten that really take the most:

| Package | Estimate | Best possible |
| --- | ---: | ---: |
| uuid | 97 % | 100 % |
| js-yaml | 12 % | 46 % |
| acorn | 8 % | 39 % |
| semver | 7 % | 96 % |
| markdown-it | 5 % | 60 % |

So the report says that its order is an estimate, and takes a CPU profile. The
website shows measured times only.

### Limits

- Only the IR path makes the report; `ir: false` and `--target linear` have none.
- A place without a cause is one whose value the source does not name.
- A profile finds a function by where its code begins, so it must be of the
  module that the same compile writes with `--no-optimize`. V8 may still inline
  a function into its caller, whose time then grows; the reports of the website
  are measured without that.
- Garbage collection is not counted for any function: 10 to 14 % of the samples
  of json5 and markdown-it.

### Review with fresh context

Its verdict on the first version was "not ready". All 15 findings are fixed. The
serious ones: a function named `valueOf` or `toString` made the compile fail;
measured time went to functions by name, so markdown-it lost 42 % of its time to
names that several functions share, and a JavaScript function of the same name
counted as the program's. Time now goes by the place of the code, checked with a
real profile. Copies that the backend specializes (`f__views`) are only known by
name; those of a name that several functions share get no time: 0.1 % in
markdown-it, none in acorn and json5.
