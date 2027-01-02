---
id: 11024
title: "Website: one speed bar for cold and warm, V8 as the reference, the measured setup below"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11021, 11020, 9457, 9435, 10130]
---

# #11024: combined speed bars

## Problem

The project lead on 2027-01-01: "Test a new combined speed barchart that combines cold and warm as a red extended blue bar.
Show both cold and hot v8 marks as reference. Use V8 instead of JS as a reference mark name across all sites. Describe as a
footer what setup exactly was tested eg node and version to reproduce."

Before, cold and warm had a bar each, both relative to V8 in the same state. The reference was called JS on the homepage, V8
on the benchmark page and Node on the npm page. Only the eval section said what it was measured on.

## Implementation Plan

- `benchmark-bar.js`: one bar on a logarithmic scale of speed relative to the warm baseline. Blue ends at the first run, red
  at the warm speed, and the baseline's two speeds are marks. Equal factors are equal lengths there, so the distance from an
  end to its mark is the figure beside the bar. First runs are up to a million times slower than a warm call (npm), which no
  linear scale can show. Each table has a scale that fits its speeds.
- `benchmark-speed-data.js`: `speedsFrom` is the one rule for the speeds of a row. It replaces seven pairs of divisions and
  adds the two first runs relative to the warm baseline. `loadResults` is the one way to read a results file.
- `benchmark-setup.js`: the line below each chart, from the results files: day, versions, machine, commit, and the command
  that repeats the run. What a file does not say is left out.
- `scripts/lib/measurement-environment.mjs`: what every benchmark records about its machine. The manifest, Octane, the npm
  report and the eval section use it. Figures published before this change have no processor.
- Octane's NavierStokes runs 15 rounds in its first call (`minReps`): `publish.mjs` now stores the time
  per round, as for the warm runs, so that both fit on one scale.

Acceptance criteria:

- [x] One bar for both speeds with both marks, on the homepage, the benchmark page, the npm page and the Python page.
- [x] The reference is called V8 everywhere (CPython on the Python page).
- [x] A setup line below every chart, nothing in it that the files do not say.
- [x] Quality: no second bar form left, one rule for speeds, one for the environment.

## Verification

`tests/issue-9457.test.ts` (the bar and its scale), `tests/issue-11024-benchmark-setup.test.ts` (the setup line and what the
benchmarks record), and the existing tests of each section. Looked at in Chromium at 1300 and 390 px with the published
figures.
