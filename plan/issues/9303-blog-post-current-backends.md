---
id: 9303
title: "The blog post shows both backends from the published results, and when it was published"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: bug
area: website
goal: test-infrastructure
sprint: current
---

# #9303 — the blog post still splits the results by JS host and standalone

## Problem

`website/blog/index.html` showed the retired JS host next to the standalone lane of direct codegen, drew only the JS
host's history, and described a "host mode" that no longer exists. It carried no date, so a reader could not tell
which statements are from July.

## Implementation Plan

- One donut per backend, WasmGC and linear memory, read through `t262-view-state.js` like the homepage (#9212); a
  backend without a measurement says so. No figure is typed into the page as a fallback.
- `<t262-conformance-trend>` replaces the page's own copy of the history chart.
- The byline shows the publication date (first merged on 2026-07-03, pull request 2605) and the date of the numbers.
- Statements about July stay, with their date: 74.0 % with a JS host (31,881 of 43,106, run of 2026-07-03) and 46.4 %
  standalone (20,001 of 43,106, as published in the post).

Acceptance: `tests/issue-9303.test.ts`; the page checked in a browser with the live results.
