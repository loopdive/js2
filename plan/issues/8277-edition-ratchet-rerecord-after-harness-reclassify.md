---
id: 8277
title: "Re-record the edition ratchet baseline after #8270 moves 42 harness self-tests out of ES5"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: ci, test262
language_feature: n/a
goal: test-infrastructure
sprint: current
depends_on: [8270]
related: [8270, 7551]
---

# Re-record the edition ratchet baseline after #8270

## Problem

#8270 classifies untagged harness self-tests by their syntax. 42 of them leave
ES5 (25 to ES2015, 17 to ES2017). `scripts/test262-edition-ratchet-baseline.json`
still records the old totals, so once #8270 is on main:

- **ES5 reads as a partial run.** `scripts/test262-edition-ratchet.ts` puts an
  edition in `partial` when a run sees fewer rows than the baseline total
  (8,987 < 9,029). ES5's count floor is then skipped.
- **`--update` refuses to bank anything, for every edition.** The update path
  exits 2 whenever `partial` is non-empty and `--force` is not given. No
  edition's floor can rise until the baseline is re-recorded.
- **The 42 `scripts/test262-edition-reclassified.json` entries have no
  expiry.** `readReclassified` exempts them from the `missing` check for as
  long as they are listed.

## Implementation Plan

A reviewed hand edit, landed right after #8270 (CLAUDE.md: lowering an edition
entry is a hand edit with a reason; `--update` never lowers a number).

1. `scripts/test262-edition-ratchet-baseline.json`:
   - ES5: total 9,029 → 8,987, pass 9,028 → 8,986 (the one listed exception
     stays). `completed: true` stays.
   - ES2015: total 11,704 → 11,729.
   - ES2017: total 690 → 707.
   - Pass floors of ES2015/ES2017 are left to the next `--update` on a full
     run, which may raise them and never lowers them.
2. Delete the 42 entries #8270 added to
   `scripts/test262-edition-reclassified.json`, once a main measurement
   (the daily IR run and the legacy push report) has the new edition split.
3. Re-check the numbers against a full run on main before editing: the
   counts above come from `editionPaths` on origin/main 9321ba6ac1 with
   test262 b363f29d3c (2026-12-21).

### Acceptance criteria

- `test262-edition-ratchet.ts` on a full main run lists no edition under
  NOT COVERED, and `--update` runs.
- The edition-scope report on main shows no `missing` rows for the 42 files
  after their list entries are gone.
- Code quality: only the two JSON files change; each edit carries its reason
  in this file.
