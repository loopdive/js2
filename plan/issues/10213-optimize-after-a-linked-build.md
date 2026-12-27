---
id: 10213
title: "A linked build first, the optimized build in its place: --optimize-after"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: tooling
goal: performance
related: [10100, 10129, 10172]
assignee: "ttraenkler/claude-recompile"
flat-dir-budget-allow:
  - src/cli-whole-build.ts # 2026-12-27 (#10213): beside the other modules of the command line (cli-heap.ts, cli-build-store.ts)
---

# #10213 — A linked build first, the optimized build in its place

## Problem

`--package-link static` builds in seconds after an edit, but the program runs slowly, because the optimizer sees each part
alone. Acorn parses 226 KB (median of 25 runs, no Binaryen, Node 24, 2026-12-27, branch of #10172 at 9c8a8bd55):

| | whole | linked |
|---|---|---|
| WasmGC | 77 ms | 670 ms |
| linear memory | 80 ms | 360 ms |

So a user needs both builds: one at once, and one for shipping.

Making the second one from stored IR of the packages was measured first: the IR of Acorn compiled alone is the same as in a
program for 24 to 30 % of its code before any optimizer step, since types found over the whole program are in it. Loading
it could save at most the step from source to IR, 4.1 of 15.8 s, and would lose those types.

## Implementation Plan

- `src/cli-whole-build.ts` (new): run the same command again with `--package-link whole-program` and a directory of its own
  beside the output, then rename its files over the linked ones. A process of its own, because the linked build still holds
  its memory, and because the command then needs no second path through `src/cli.ts`.
- The files are replaced only if the module is still the one this command wrote: a later command may have been faster.
- `src/cli.ts`: the flag, its refusals (`--native`, `--beside-native`, `--wat`, `explain`: they write no linked module), no
  Binaryen for the linked build.
- With `--cache-dir` both builds are kept by what is there already (#10100, #10129). No new store.

Acceptance: the linked module is written first; the final files equal those of the same command without linking; a failed or
late second build changes nothing. Quality: no build logic in the new file, one concern.

## Result (2026-12-27)

Acorn and a small program, linear memory, `src/cli.ts` run from source with `--cache-dir`:

| | linked file | optimized file |
|---|---|---|
| after an edit | 14 s | 51 s |
| nothing changed | 4 s | 7 s |

A built package starts faster than the source does, so its times are shorter.

Built and tested on branch `claude/optimize-after-link`, which contains #10129 and #10172. Work is paused; there is no pull
request. To go on: merge main, set `status: done`, open the pull request.
