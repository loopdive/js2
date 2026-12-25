---
id: 9306
title: "test262: the full IR run measures every test file, staging and Intl included"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: tooling
goal: ir-full-coverage
sprint: current
related: [9197, 9061, 9211, 1390]
---

# #9306 — count all of test262

## Problem

The pinned corpus has 53,575 test files; the published score counts 48,232. Compared file by file on 2026-12-25
(main 0bdbd0a569), the other 5,343 are:

| Files | What | Decided in |
| ---: | --- | --- |
| 3,357 | `intl402/` | not in `TEST_CATEGORIES` (`tests/test262-categories.ts`), never run |
| 1,483 | `staging/` | the same |
| 400 | proposals (`import source`, `import defer`) | run, but outside the official total |
| 103 | `language/import/import-defer/` | proposal, skipped by `shouldSkip` (#1390) |

(The 48,232 are of main's reports before #9197; since then 64 files of `ShadowRealm` are proposals, so the next total is
48,168.)

## Implementation Plan

- `ALL_TEST_CATEGORIES` = the runner's categories and the two folders. The IR path discovers with it; the legacy lane, which
  is being retired, keeps its set, so its baseline, floor and shard times do not move.
- `scripts/lib/test262-scopes.mjs` (was `test262-proposals.mjs`) says what puts a test outside the ECMA-262 editions: its
  folder or a proposal's feature tag. Runner and edition classifier both ask it. The folder wins over the frontmatter, because
  an ECMA-402 test may carry an `es5id`.
- Result rows get the scopes `staging` and `intl`, never official. Edition files get the groups "Staging" and
  "Intl (ECMA-402)" after the editions. `summary` and `official_summary` stay as they are; `full_summary` is all of test262.
- The import-defer skip no longer applies on the IR path, whose module tests need no `test` export.

Gates: the merge queue measures editions, and no edition gets a new file. The daily run is not a gate. A test of the new groups
that once passed joins the ever-green list and is then watched after each merge, like every other test outside the queue.

CI time: about 7 % more runner time for the full IR run (4,943 more files at about 4 s of compile time, four workers a
shard); the merge queue's run does not change.

Code quality: one list per question. The ratchet's copy of the edition names and the second `staging/` rule in
`generate-editions.ts` go.

Acceptance criteria: the discovered set equals the corpus; every edition keeps its files; the official total does not change.

## Result

`tests/test262-scope-classification.test.ts` compares the discovered set with the corpus and checks that neither folder can
enter an edition. A run of single files of each group through the runner, the edition generator and the report builder gives
the new rows, and the per-file edition index lists 53,575 files.
