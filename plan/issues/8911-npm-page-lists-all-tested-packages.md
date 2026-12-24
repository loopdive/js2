---
id: 8911
title: "The npm page lists every package that was tested, sample calls apart from full test suites"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
sprint: current
horizon: s
es_edition: n/a
related: [8054, 8906]
origin: "2026-12-24, project lead: add all tested npm packages to the compatibility website"
---
# #8911 — The npm page lists every tested package

## Problem

`website/public/npm-compat.html` shows 24 packages. The corpus of #8906 tests 134
popular packages with 1 to 7 sample calls each and is not on the site.

## Implementation Plan

- New component `website/components/npm-sample-calls.js` reads
  `benchmarks/results/npm-sample-calls.json` (written by #8906's
  `scripts/npm-corpus/run.mts`): one row per package, filters by outcome.
- The page has two sections, because the two sets measure different things: own
  test suites, and sample calls. The text says that matching on every sample call
  does not mean passing the package's own tests.
- `scripts/build-pages.js` copied three npm result files with three copies of the
  same block; one loop now copies all four.

## Acceptance criteria

- Every package in the results file has a row; the counts in the filters match.
- The page works at desktop and phone width.

## Result

149 different packages on the page: 24 with their own suites, 134 with sample
calls, 9 in both. Checked in Chromium at 1280 and 390 pixels.
