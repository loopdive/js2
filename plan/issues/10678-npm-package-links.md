---
id: 10678
title: Link package declarations and upstream tests on npm cards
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
related: [10067, 8054]
assignee: ttraenkler/codex-astra-npm-links
---

## Implementation Plan

Add a versioned reference file next to website/public/npm-compat.html.
In website/components/npm-compat-chart.js, load it alongside the optional
history. Show the declaration and one upstream example separately from the
tests run by this project. Show third-party types and uncertain matches
as such. Keep the existing package and playground links.

Check references against the current report, including scoped names.
Check missing data, changed versions and failed requests. Keep the measured
report usable without the references and never load external code.

## Verification

The report at db9c43ff80 rendered 78 cards with 156 matching links.
All tests link to full commit IDs. The revision for the Node declarations
is approximate. The link for which 7 labels the separate version 3 types.
The references do not contribute to any measurement or test count.

All 77 checks in eleven targeted test files passed, including unavailable
references, version changes and unrelated link origins.
