---
id: 9197
title: "test262 editions: ShadowRealm counts as a proposal, not as ES2023"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: tooling
es_edition: ES2023
goal: ir-full-coverage
sprint: current
related: [1356, 5173, 3639]
---

# #9197 — ShadowRealm is a proposal

## Problem

The edition classifier put the feature tag `ShadowRealm` into ES2023, so the 64 tests of `built-ins/ShadowRealm` counted as
open ES2023 tests (64 of 96 on main c906e04ca1). `ShadowRealm` is in no published edition: tc39/proposals lists it at stage 2.7
(checked 2026-12-25) and test262's own `features.txt` has it among the proposals.

`import-defer` and `source-phase-imports` had the same wrong year (2025). Only the scope of the result row kept them out of the
edition; the merge queue's file list (`classifyTest262File`) and `gatedThrough` did not ask for that scope.

## Implementation Plan

- `scripts/lib/test262-scopes.mjs` (named `test262-proposals.mjs` before #9306) holds the one list of proposal features. The runner's list and the classifier's copy,
  kept equal by a comment, both go.
- `classifyEdition` answers the `Proposals` sentinel for a test with such a feature, as it answers the sentinels of the
  unclassified tests. The wrong years leave `FEATURE_EDITION`.

Acceptance criteria: the 64 files are in `Proposals`; no other file changes its edition except those with `import-defer` or
`source-phase-imports`; one list instead of two.

## Result

Compared over all files of the pinned corpus: 569 change their edition, all to proposals. 64 are `ShadowRealm` (from ES2023), 505
carry `import-defer` or `source-phase-imports` (from ES2025). The tests still run and are still
reported, under proposals. Tests: `tests/test262-scope-classification.test.ts`.
