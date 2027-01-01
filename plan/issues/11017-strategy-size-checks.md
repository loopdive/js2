---
id: 11017
title: "Enforce weekly layer ceilings and small compiler units"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex-lead
sprint: current
priority: high
horizon: s
feasibility: medium
task_type: infrastructure
area: ci
goal: maintainability
related: [10761, 3400, 6797]
---

## Problem

The strategy approved in PR 10779 sets limits that the existing gates cannot enforce. Grants
let the compiler grow between reviews. On main f66db30f0b, the middle and output layers
already exceed the 1 January board by 204 and 9 code lines respectively.

## Requirements

- Enforce independent weekly ceilings of 150,446 middle, 118,826 built-ins and 80,128 output
  code lines from the board at 2041836ac. A grant cannot cross a ceiling. Allow partial
  reductions of inherited excess. Prevent a PR from raising the weekly numbers.
- Cap new functions at 80 lines, files at 500 lines and every compiler folder at 40 direct
  TypeScript sources. Existing oversized units cannot grow. Keep stricter directory checks.
- Test boundaries, grants, existing excess, moves and new folders. Preserve reporting,
  post-merge maintenance and source coverage. Change no compiler output.
- A different session reviews the requirements, generality and placement before release.

## Implementation Plan

Use the existing loc, func and flat-dir gates under scripts/ and the shared source and
layer counters in scripts/lib/. Compare the weekly limits to the full affected layer on
growth. Keep the limits separate from the post-merge baselines. Compare unit sizes to
the merge base. Extend the gate fixtures in tests/ and update the guidance in CLAUDE.md.
Run the affected tests and all quality ratchets against main.

## Result

The three existing gates enforce the limits. Exact source moves keep unit ceilings
one-to-one. The destination directory and layer still count every addition. A weekly
review lowers scripts/weekly-layer-limits.json when the layer has shrunk. No grant
raises a ceiling. No compiler sources or generated baselines changed.

Independent review found a risk of raising existing function ceilings during migration.
The migration now preserves the smaller size and the fallback honors the new limits.
Six targeted suites passed, 99 tests in all, including moves and snapshot maintenance.
No test262 run for this tooling change.

Land after the finished Python package move. On 4ca800e859 its four new folders
above the limit have 136, 96, 51 and 41 direct sources. Recheck against main before
releasing the hold.
