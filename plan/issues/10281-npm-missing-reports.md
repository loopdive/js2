---
id: 10281
title: Separate missing npm measurements from compiler failures
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [10067, 10244]
---

## Reproduction

The first partial refresh after the catalog expansion listed 78 packages.
54 lacked a worker report and a previous result. Their placeholder compile
flags looked like real failures and their assembly dates looked like
measurements. The page also called the entire catalog upstream tests.

## Implementation Plan

Use the refresh-failed marker to distinguish missing reports from older
results. Keep missing rows searchable by package name and show them in
a separate group with a plain npm link. Count only runtime reports for
the compile and validation fractions, including after edition filtering.
Exclude placeholders from the date range even on repeated refreshes.
Describe upstream tests, API comparisons and type checks separately.

## Validation

50 tests passed across aggregation, freshness, coverage, edition filtering
and chart paths. The actual component rendered the ba8f8b59860ebc snapshot
in jsdom with 78 cards, 22 validated entries, two compile failures and 54
missing reports. No card linked to an empty npm version. The underlying
committed report and history are unchanged.

Regression coverage in tests/issue-10067-npm-coverage-view.test.ts, tests/npm-compat-partials.test.ts and tests/npm-compat-page-freshness.test.ts.
