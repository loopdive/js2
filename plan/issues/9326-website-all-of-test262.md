---
id: 9326
title: "The website shows a score for all of test262: editions, draft, proposals, staging and Intl"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: feature
area: website
goal: test-infrastructure
sprint: current
depends_on: [9212]
---

# #9326 — a score for all of test262

## Problem

The daily run is to measure every file of our test262 copy (#9306). The site has no place for staging and Intl. The
slider's last stop is called "Proposals", and the report page's card of that name shows the figures of the draft
edition ES2027, not of the proposals. At its default position the report page lists proposal failures that the score
above does not count.

## Implementation Plan

- `t262-charts.js`: the timeline also reads the groups outside the editions (`outsideRows`). The last stop is "All of
  test262" once the results have staging; older results keep the old name. Its text gives each group's own figure.
  The scope value `overall+proposal` stays, because shared links carry it.
- `t262-conformance-trend.js`: that stop has its own line, `full_summary`, from the first run that measured staging.
  The headline and its line keep their population, so no line mixes two totals.
- `report.html`: a card per outside group, the draft labelled as such, and category and root-cause lists that show
  what the score above counts.
- `report.html`: the root-cause list loses its filter "Standalone-only (not in JS host)". The JS host is retired, and
  Thomas asked for no JS host switch on the site (2026-12-25).

Acceptance: `tests/issue-9326.test.ts`; both pages checked in a browser with results of the old and of the new shape;
no total typed into any text.
