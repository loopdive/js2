---
id: 10340
title: "Keep public compiler and export checks in the required issue-test selection"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ci-hardening
parent: 10339
related: [9959, 8546, 10026, 10336, 10337]
assignee: "ttraenkler/codex"
---

# Keep public compiler and export checks in the required issue-test selection

## Problem

The review reproduced a stack overflow in an unchanged export test. The [queue run on d06378f37a](https://github.com/loopdive/js2/actions/runs/52256173441/job/161604566757) skipped the complete root suite. The first seed of `scripts/issue-tests-baseline.json` is still absent. The local selection at ea111ca3 includes 6,157 files, of which the four unconditional issue tests cover different behavior. The full suite needs a complete, reviewed measurement for its first baseline.

## Implementation Plan

- Inspect the actual lists from `scripts/select-changed-issue-tests.mjs` and `scripts/known-failures-gate.mjs` and the required jobs in `.github/workflows/ci.yml`. Avoid duplicating coverage already run on every compiler change.
- Add a small, known-green selection for public entry points and host value behavior. Test the selection even when the change is solely under `src/`. Exercise a missing-file control. Keep the existing required tests and the independent post-merge measurement intact.
- Check the original failing async case separately. Do not mark the suite seeded from partial data. Record what still needs the main run and the dedicated fixes in 10336 and 10337.

## Result

The selector now always includes the public IR smoke, bridge presence and promise files alongside the four existing checks. Missing files and an empty required selection fail explicitly. The bridge and async fixes add their regression cases to these same files.

All 57 selector tests passed, including the production source-only selection and missing-file control. The seven files passed in a single fork with the CI heap limit (51 passed, one pre-existing skip). This preserves the post-merge measurement. The first complete baseline still needs a reviewed full run.
