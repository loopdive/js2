---
id: 8872
title: "Remove the unused locale canonicalizer of #6809 in favour of the Intl library"
status: backlog
sprint: Backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 6717
related: [6717, 6809, 8843]
---

# Remove the unused locale canonicalizer of #6809 in favour of the Intl library

## Problem

The repository has two canonicalizers of Unicode locale identifiers:

| | `src/shared/intl-locale-canonicalization.ts` (#6809) | `src/stdlib/intl/` (#8843) |
| --- | --- | --- |
| Lines | 1,050 | `language-id.ts`, `locale-id.ts`, `subtags.ts`, `table.ts` |
| Used by | `tests/issue-6809-intl-locale-canonicalization.test.ts` only | `Intl.getCanonicalLocales`, `Intl.Locale` |
| Data | a small table in its test. It rejects the committed `assets/intl/generated/locale-data.json`: "unicodeExtension.keys.tz.typeAliases has unsupported syntax" (run 2026-12-23) | all aliases of CLDR 48.2.0 |
| Last change | 2026-10-11 | 2026-12-23 |
| Can be in a compiled program | no, it was planned as input of an emitter | yes |

## Proposal

Remove the module, its test and its row in `scripts/compiler-boundaries.json`. #6809 is `in-progress` and assigned to
`ttraenkler/codex-intl-locale-parser`, so the owner has to agree first. #8843 did not touch the file.

## Implementation Plan

1. Ask the owner of #6809 on the coordination PR. Set #6809 to `wont-fix` with a link to #8843, or close it as its lane wishes.
2. Take over each case of the test that the table in `tests/helpers/intl-answer-table.ts` lacks. The test's own aliases
   (`old`, `neo`) do not exist in CLDR and are not taken over.
3. Delete the module, the test and the row. Remove the note in the header of `src/stdlib/intl/index.ts`.

## Acceptance criteria

- `grep -r intl-locale-canonicalization src tests scripts` finds nothing.
- `tests/issue-8843-intl-locale.test.ts` passes with the added cases.
- One canonicalizer is left in `src/`.
