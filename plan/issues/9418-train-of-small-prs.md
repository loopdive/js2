---
id: 9418
title: "Fourteen small open PRs in one queue entry"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: infrastructure
area: ir
goal: ir-full-coverage
sprint: current
related: [9152, 9204, 9231, 9235, 9265, 9288, 9290, 9293, 9303, 9346, 9355, 9363, 9368, 9377]
---

# Fourteen small open PRs in one queue entry

## Problem

97 of 116 open PRs conflicted with main on 2026-12-25, so the merge queue ran empty. One by one, each landing makes the next
PR conflict again.

## Implementation Plan

Merge the heads unchanged into one branch and resolve in the merge commits: PRs 9031, 9078, 9093, 9101, 9105, 9165,
9166, 9174, 9186, 9192, 9210, 9234, 9235 and 9247. GitHub marks each as merged when the branch lands.

Quality: a conflict keeps one of two mechanisms, never both.

## Result

| Conflict | Kept |
| --- | --- |
| `regexp-unicode-ranges.ts` (#9293) | main's scan; the PR brings its test and issue file |
| `wasm-exn-render.mjs` (#9346) | main's shared reader; the PR's text for IR modules is `irThrownText` beside it, on one slot reader |
| `src/optimize.ts` (#9368) | the PR's lookup of `wasm-opt`, main's source map and inlining budget |
| `src/ir-option/compile.ts` (#9265) | the PR's syntax errors, with their places through main's `define` mapping |

`native-realm.ts` crossed its size limit through the sum of the PRs. `reserveKernelRegExp` reads its RegExp strings once now, and the file is
below the limit.

A program on a compiled library (#8635) did not build with the shared RegExp literals of #9231: library and program number their literals
separately, and both reserved the same objects. Each keeps its own now (`tests/issue-8635-program-on-compiled-library.test.ts`).

PRs 9100 (#9213) and 9126 (#9239) are left out: 9100 makes appending a short constant in a loop two to three times slower on WasmGC
(0.073 to 0.221 ms for 10,000 appends, measured 2026-12-25 by the benchmark lane), and the JSON writer of 9126 needs the number formatter, which
a program on a compiled library does not reserve.

The queue runs every test file a PR changes, so three files that were red on main are brought up to date: the number formatter has 15
declarations (12 functions), the async support 75 buffers with 402 calls, and the Prepared path writes source maps (#9194), so
`issue-3525-prepared-pipeline-presentation` no longer expects a refusal.
