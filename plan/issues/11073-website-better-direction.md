---
id: 11073
title: "Website: every speed, time and size says whether higher or lower is better"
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
related: [11024, 11020]
---

# #11073: higher or lower is better

## Problem

The project lead on 2027-01-02: "Mention in each performance section if higher or lower is better", "Site wide". The speed
bars stand beside times and sizes, where the smaller figure is the better one, and only three places on the site said so.

## Implementation Plan

The direction belongs to the column that a figure stands in, so it is stated once where the site defines its columns:

- `benchmark-bar.js`: `speedScale`, which stands above every column of speed bars on all pages.
- `benchmark-rows.js` (benchmark page, npm page): `better` on the other entries of `COLUMNS`, shown by `heading`.
- `shared/demo.js`: the same field for the tables of the demos; `cost` marks a column with times or sizes, for `figuresTable` and the tables of the demos.
- Written by hand, so edited by hand: the homepage's WASI figures, the edge demo's two tables, both files of the white paper,
  the application benchmark's line, the Python page's introduction and size, the playground's sidebar and its output.

Acceptance criteria:

- [x] Every chart and table of speeds, times and sizes on the site says which direction is better.
- [x] Quality: one field or helper for each kind of table, no list of columns beside the definitions.

## Verification

`tests/issue-11073-better-direction.test.ts` (both shared tables), `tests/issue-10067-npm-coverage-view.test.ts` (the npm
details). Looked at in Chromium at 1300 and 390 px with the published figures.
