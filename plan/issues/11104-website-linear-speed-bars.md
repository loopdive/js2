---
id: 11104
title: "Website: speed bars on a linear scale"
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
related: [11024, 9457, 11078, 11082]
---

# #11104: linear speed bars

## Problem

The speed bars had a scale in powers of ten, so 0.25× ended close to V8's line. The project lead on 2027-01-02: "The benchmark
scale is not linear". On an iPhone the two switches in the header also had no text, only arrows.

## Implementation Plan

- `benchmark-bar.js`: one linear scale from 0. On it, a first run relative to V8's warm speed (#11024) would be too short to
  see, so cold and warm each have half the height of the track and are relative to V8 in the same state. One line at 1×
  stands for both. `first` and `baselineCold`, which only the old bar needed, leave `speedsFrom` and the medians.
- The scale ends at the first of 2, 4, 10, 20, 40, 100 that holds two thirds of the figures. Native programs start up to 99
  times as fast as V8 (published npm results of 2027-01-02): on a scale for all of them
  the others would be a few pixels long. Longer bars end in an arrow, and the exact figure stands beside them.
- `site-nav.js`: the switches have a `width` instead of a flex basis. WebKit ignores the basis when it sizes the row around
  controls that are still empty. Reproduced in WebKitGTK: 40 and 56 px before, 96 and 136 px after.

## Acceptance Criteria

- [x] A program with a quarter of V8's speed gets a quarter of the way to V8's line, on every page with speed bars.
- [x] Same height, colors and gradients of the charts as before.
- [x] The switches show their text in WebKit.

## Test Plan

- `tests/issue-9457.test.ts`: positions on the scale, a missing first run, bars beyond the scale.
- The header in WebKitGTK, the pages in Chromium at 1300 and 390 px.
