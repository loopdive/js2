---
id: 10679
title: Share package references with the sample call results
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
related: [10678, 8911]
assignee: ttraenkler/codex-astra-npm-links
---

## Implementation Plan

Use one versioned reference file and one small web component for both
npm-compat-chart and npm-sample-calls. Keep metadata loading independent
of both reports. Distinguish tests from related examples and type tests.
Verify each package version, failed requests, filtering and publication.

## Verification

The two reports share 21 package versions. The common index has 191
versions and the page loads it once. Rendering the current reports
verified 156 links on 78 cards and 268 links in 134 table rows. The
table still lists 264 sample calls. The references are independent of
the reported counts. No external package code is loaded by the page.

Tests cover rendering before the reference element is registered,
failed requests, changed versions, type tests, a related test suite
and the existing filters. All 54 checks in nine files passed.

The shared regression is in tests/issue-10678-npm-package-links.test.ts.
It renders sample calls before loading the element and checks that both
rows use a single request while retaining their original call counts.
