---
id: 10067
title: "Show npm test and benchmark coverage and separate blocked API calls"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: website
goal: npm-library-support
related: [8054, 10041, 10048]
---

## Problem

The public report at 08:06 UTC on December 27 contained 24 packages with
test counts. Only 11 had a measured dynamic comparison. A dash on the
other 13 cards hid why. With a history, a chart legend could show an old
speed despite a failed latest measurement. Four records contained an
additional API comparison that the cards did not display. In particular
the ESLint shared utility tests passed while its API driver ran out of
memory and its performance drivers failed to compile.

## Implementation Plan

1. In `website/components/npm-compat-chart.js` count reported tests,
   all passing selections and current measured comparisons for each input
   mode in the active edition filter. Keep the existing compile and
   validation counts. Distinguish stale records.
2. Show API outcomes independently of the suite. Where there is a measured
   speed, show the paired timings in the matching input mode. Keep times
   and ratios absent on a failed or skipped run. Surface the failing phase
   or reason without rendering untrusted diagnostic output as HTML or
   dumping process logs. Label historical readings on failed refreshes.
3. Exercise the shipped component using jsdom and the public data schema,
   including a mixed API outcome, history, static-only measurements, missing
   fields, stale data and filters. Keep the generated JSON under the
   control of the existing measurement workflow.

## Final verification

25 focused tests across six files passed. Rendering the 24 published records with their history identified four additional API checks and three carried records. Generated results were left untouched.
