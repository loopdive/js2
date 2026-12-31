---
id: 10684
title: Link benchmark packages to their sources, declarations and tests
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: website
goal: npm-library-support
related: [10678, 10679]
assignee: ttraenkler/codex-astra-npm-links
---

## Implementation Plan

Complete the package reference list with nine benchmark packages and
two build helpers. Link each package to its original source, types and
a representative test from the same revision as the source. Keep the
reference list separate from measured results. Share one request, link
renderer and version index with the other sections.

## Verification

The shared index covers 195 package versions. The benchmark list adds
four versions. Where the benchmark uses a different entry point or
test, its links override only those fields for that list.

The regression in tests/issue-10678-npm-package-links.test.ts checks
versions, helper labels, source and test revisions, entry point overrides
and the fallback when the shared index is unavailable. All 55 tests in
nine files passed. Checked 457 rendered links against local references
and verified the layout from 320 to 1440 pixels.
