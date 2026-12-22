---
id: 8483
title: "31 rows in twelve test files fail on main"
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
related: [8117, 8405, 8427, 8446, 3518, 3521, 3525, 3527, 3528, 7981, 7996, 8047]
origin: "Found while #8405, #8427 and #8446 had to change these files"
---

# #8483 — 31 rows in twelve test files fail on main

## Problem

Nothing runs a root test file until a PR changes it, so these went red unnoticed. Measured on main `f1df84e337`,
2026-12-22, each file in its own process. The queue wants every changed file green, so the PRs that have to change a file
mark its rows `it.fails`: #8405 the first three files, #8427 the next three, #8446 the four after that. The last two files are left as they are.

| File | Rows | What happens |
|---|---|---|
| `issue-3518-string-repeat-ir` | `refuses the host string_repeat provider…` | the option is refused with another message |
| | `executes repeat on the JS target…` | the call from JS throws a `TypeError` |
| | `throws RangeError for a result longer than the string limit` | the error is no `RangeError` |
| `issue-3521-linked-string-parser-abi` | both rows `lowers the exact linked Parser edge…` | the expected entries are missing from an empty list |
| `issue-3528-frozen-body-handoff` | seven rows | two digests differ, and owners are accepted or declined differently than expected |
| `issue-3518-object-create-null-source-admission` | `retains the unchanged source intrinsic…` | the consumer accepts the program, the test expects a refusal |
| `issue-3518-provider-verification-ownership` | the `async plan` row | the module exports four names more than the test lists |
| `issue-7354-f0-dead-top-level-bindings` | `keeps the conversion of the Script global…` | nothing is thrown, a `RuntimeError` is expected |
| | the `let Infinity` row | the program returns, node throws a `SyntaxError` (see #7445) |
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

- No `it.fails` names #8483, and all twelve files are green on main.
