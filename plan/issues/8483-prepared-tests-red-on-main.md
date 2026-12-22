---
id: 8483
title: "15 rows of Prepared tests fail on main"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir, testing
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
related: [8117, 8446, 3518, 3525, 3527, 7981, 7996, 8047]
origin: "Found while #8446 changed how these files write a binary"
---

# #8483 — 15 rows of Prepared tests fail on main

## Problem

Nothing runs a root test file until a PR changes it, so these went red unnoticed. Measured on main `f1df84e337`,
2026-12-22, each file in its own process. #8446 has to change the first four files, and the queue wants every changed
file green, so it marks those 13 rows `it.fails`. The last two files are left as they are.

| File | Rows | What happens |
|---|---|---|
| `issue-3518-program-codec-replay` | `[defect 2] emission transitions are private` | the consumer exports two names more than the test lists |
| | `replays the program in a child…`, `[defect 7] replays an A-produced program…` | the consumer loads `ir/from-ast.ts` by way of `frontend/builtins/build-ir.ts` |
| `issue-3525-emitted-physical-plan-observation` | six rows `… permanently poisons only that emission…` | a changed body is not noticed; a changed function list is, with another message |
| `issue-3527-emitted-support-receipts` | `refuses a modified completed helper body`, `refuses reordered physical functions` | neither is noticed |
| `issue-7981-prepared-receiver-layout` | `keeps receiver layouts for direct Get alone…` | the module traps (`unreachable`) |
| | `keeps argument views separate from this…` | gets 0, expects 3 |
| `issue-7996-prepared-helper-layouts` | the only row | no layout is found |
| `issue-8047-prepared-inherited-lookup-pairs` | the only row | gets 0, expects 6 |

## Implementation Plan

- Find the commit that turned each row red (`git bisect` over the file's own process).
- The 7981 and 8047 rows come first: a trap and two wrong numbers may be a defect of the compiler, not of the test.
- For the others decide whether the guarantee still holds. If it was given up on purpose, the row goes; if not, the code
  is repaired. Either way `it.fails` goes.

### Acceptance

- No `it.fails` names #8483, and all six files are green on main.
