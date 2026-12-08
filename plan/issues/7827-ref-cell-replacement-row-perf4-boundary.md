---
id: 7827
title: "Main red: native ref-cell `rejects changed cell replacement` expects the per-query layout audit #7378 removed"
status: done
completed: 2026-12-05
assignee: claude/T-main-red2
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [3518, 7354, 7378, 7810]
---

# #7827 — Ref-cell replacement row expects the removed per-query audit

## Measurement (main `5fef13a7`, 2026-12-05)

`tests/issue-3518-native-ref-cell-resources.test.ts` fails 1 of 29 tests:
`issued scalar mutable-cell ownership › rejects changed cell replacement`. It blocks #7777's pre-push hook.

The first bad merge is #7378 `95446a21` (#7354 Perf4). The row passes on its first parent and fails on the merge.

## Root cause

The row swaps the reserved cell struct for an equal-data clone: `f.module.types[idx] = structuredClone(type)`. It then
expects `requireNativeRefCells` to throw.

- **What changed.** `requireNativeRefCells` compares the cell layout by data, so it accepts an equal clone. Before
  #7378 it still threw, because every ledger query also ran the layout audit, and the audit compares population
  slots by identity. #7378 moved that audit to the phase boundaries on purpose (freeze, seal and the validator
  stage), to cut about 18 s from a realm compile. It updated about 20 sibling test files and missed this one (as with
  #7810's resources file).
- **The contract is unchanged.** The substitution is still refused, by the next boundary: `freezeReservations`
  throws "missing, substituted or reordered types population slot 0". Bringing identity checks back into each query
  would undo #7378's intended change. So the premise "the query refuses it" is outdated, and the test is what needs
  fixing.

## Implementation Plan

- `tests/issue-3518-native-ref-cell-resources.test.ts` only. For `replacement`, assert the refusal at
  `freezeReservations` with the audit's message, as #7378 did for its other test files.
- The four data mutations (name, inner, mutability, field population) are still refused by the query. Their row
  now pins the query's message, "changed mutable cell layout".
- No `src/` change.

## Result

- `tests/issue-3518-native-ref-cell-resources.test.ts`: 29/29.
- No `src/` or `scripts/` change, so no compiled output can change.
