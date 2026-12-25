---
id: 9421
title: "Land the web page, WASI and boundary PRs together (train 1)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: infra
area: ci
language_feature: n/a
goal: maintainability
related: [8957, 9189, 9075, 9116, 9197, 9227, 9145, 9151, 9219, 9223]
loc-budget-allow:
  # 2026-12-25: the page's host is made where the other host imports are answered (PR 9116).
  - src/runtime.ts
---

# #9421 — Land the web page, WASI and boundary PRs together (train 1)

## Problem

Ten pull requests on the web page, the WASI command, the command line and string crossing touch the same files
(`src/ir-option/compile.ts`, `src/value-bridge-handles.ts`, `src/runtime.ts`). Landing them one at a time costs a
merge-queue round and a conflict each.

## Implementation Plan

- Merge the heads unchanged, topmost first, one merge commit each: 8957, 9227 (with 9197), 9189 (with 9075 and 9116),
  9151 (with 9145), 9223, 9219.
- Where two of them build the same mechanism, keep one of the two and remove the other in the merge commit.
- Acceptance: the changed tests of every contained PR pass, a sample of test262 gives the same verdicts as main, and no
  mechanism exists twice.

## Result

| Merge | What met | How it was resolved |
| --- | --- | --- |
| 8957 | the option table of `options.ts` got a required row for `environment` | the option is refused by a row, not by a check of its own |
| 9227 | host functions of linear memory beside main's call graph | one `HostRegions` record next to `CallGraph` and `LoopFields` |
| 9189 | the page library and the text calls both extend the value bridge | the page uses the bridge's text calls; it has no copy of them |
| 9151 | the playground passed `ir: false` for its examples | the option is gone; the default path compiles them |
| 9223 | errors of the checker and the substitution of `define` | both error lists go through the one function that maps a place back |
| 9219 | `import()` of a computed name and main's import phases | one `isComputed` that asks the checker |
| main | Node's modules (PR 9130) join the files of a program | they join before the page is looked for |

Two mechanisms broke only together, and the train repairs them:

- 9219 types the tests of a value as `boolean`. A program that reads a `DataView` with and without `littleEndian` then
  called one runtime function with two signatures, and the precompiled realm library holds every such call. The
  parameter is a `boolean` in the contract now (`tests/issue-9421-data-view-endianness.test.ts`).
- The page was looked for in Node's library too. The page and the program's needs read one list of the program's own
  sources (`ownSources`).
