---
id: 11119
title: "Website: one extended speed bar with both marks of V8, and labels on every bar"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: npm-library-support
related: [11104, 11024, 11078, 11082]
---

# #11119: one extended speed bar, labelled bars

## Problem

#11104 drew cold and warm as two half-height bars with one mark. The project lead on 2027-01-02, with an iPhone screenshot:
"Why do we have two speed bars now instead of the extended and where is v8 cold? Also the size bars are unclear".

## Implementation Plan

- `benchmark-bar.js`: one bar per build again, blue to the first run, red on to warm, with one mark each for V8 cold and V8
  warm. The scale stays linear from 0 (#11104). Everything in the track is relative to V8 warm, so `speedsFrom` and the
  medians give `first` and `baselineCold` again. On the npm page V8's own first call is at a median 0.00007 times as fast as
  its later ones (published results of 2027-01-02), so blue and V8's cold mark are thin lines at the start there. The page
  says so, and the figure still compares cold with cold.
- One `barWith` draws the figures, the track and the labels below them for speeds, runtimes and sizes. It replaces the one
  of `benchmark-stacked-bar.js` and the grid of its own that each kind had, so all bars start at the same edge.
- A size bar always names its figures ("program", "with V8") and V8's own size. On phones the heading is soon out of sight,
  so there the first speed bar of each program has its labels too.

## Acceptance Criteria

- [x] One bar per build, V8 cold and V8 warm marked and named, linear scale.
- [x] The size bars can be read on a phone without pointing at them.
- [x] Speed, runtime and size bars of a build start at the same left edge on a phone.
- [x] One function builds every bar, no second grid.

## Test Plan

- `tests/issue-9457.test.ts`, `issue-9435`, `issue-11078`, `issue-11082`: positions, marks, labels, medians.
- The pages in Chromium at 1300 and 390 px.
