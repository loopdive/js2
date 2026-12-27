---
id: 9960
title: "Final steps keep the code they do not change"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
goal: performance
parent: 9375
depends_on: [9923]
related: [9375, 9783, 9923]
assignee: "ttraenkler/claude-wasm-columns"
---

# #9960 — Final steps keep the code they do not change

Follows [9923](9923-final-steps-search-wasm-code-in-columns.md), which writes every list of instructions down once as
rows of numbers. A step that copies a list without changing anything makes it a new list, which is written down again.

## Measured (Acorn, 2026-12-27, on the head of 9923)

2.94 million rows were written in a build. 469,107 of them, in 60,782 lists, were copies of a list that was already there
and equal in every instruction.

| Step | Equal rows |
| --- | --: |
| `carryRealmState` | 333,059 |
| what `preparePropertyReads` handed on | 208,130 |

The second row shows up once the first is fixed, so the two do not add up.

## Implementation Plan

- `preparePropertyReads` keeps a function where nothing changed, through `withBody` of
  `src/wasm/model/instruction-walk.ts`, like the steps of [9783](9783-final-passes-keep-unchanged-code.md).
- `carryRealmState` gives a shared block one version for each fact that holds on a way into it. Only the first version may
  be the block itself: two of them would look shared again to the steps behind it.
- Same bytes: Acorn, and the 805 programs of `scripts/prepared-byte-identity.mts`.
- Quality: no new helper, no second way to keep a list.

## Result

- 131,343 equal rows are left, in 33,399 lists. Most come from steps that write the same small arms again
  (`cleanEntries`, `outlineCheckedArms`); they go away with [9963](9963-wasm-code-in-columns-to-the-binary.md).
- Acorn's whole build, three pairs in turn on Node 24: 31.66, 31.83, 31.50 s before, 29.36, 30.20, 30.36 s after.
- Same bytes for Acorn and the 805 programs.
- A review ran old and new `carryRealmState` against each other on 20,000 random modules with shared lists: the text of
  every function was the same.
