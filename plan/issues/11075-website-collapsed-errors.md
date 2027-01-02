---
id: 11075
title: "Website: the error message of a failed benchmark is collapsed"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11073, 11024, 8911]
---

# #11075: collapsed errors

## Problem

The project lead on 2027-01-02: "If one does not succeed the error message should be collapsed by default." The Octane
section showed a crash report of clang, more than 4,000 characters, in the place of each bar.

## Implementation Plan

- `benchmark-problem.js`: `problemNote`, the one way to show why a figure is missing: the reason in a few words, and the
  error message behind it in a closed `<details>`.
- `benchmark-speed-data.js`: a row keeps the reason (`problem`) and the message (`error`) apart. It joined them before.
- Used by the tables of the benchmark page (`benchmark-rows.js`), the charts of the homepage and the Python page
  (`benchmark-speeds.js`), the applications (`benchmark-applications.js`) and the sample calls (`npm-sample-calls.js`), whose
  column "First error" it replaces.

Acceptance criteria:

- [x] No error message of a benchmark or a sample call is open when a page loads; one click or the keyboard opens it.
- [x] Quality: one helper for every place.

## Verification

`tests/issue-11075-collapsed-errors.test.ts`, and the existing tests of the components. Looked at in Chromium at 1300 and
390 px with the published figures.
