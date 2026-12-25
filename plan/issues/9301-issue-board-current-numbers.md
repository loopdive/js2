---
id: 9301
title: "The issue board shows the current score, the newest finished issues first, and every live issue"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: bug
area: website
goal: contributor-readiness
sprint: current
---

# #9301 — the issue board looks frozen

## Problem

The board's data is rebuilt with every deployment, several times an hour, and matched main on 2026-12-25. The page
hid that:

- The pass rate, its age and the commit in the corner came from the retired JS host lane's snapshot in the baselines
  repository, which nothing has written since 2026-10-11 (81.6 %, "74.2d"). The fallback was the same lane's history.
- "Sprint 77" was the last git tag; work has run under `sprint: current` since.
- The Done column was sorted by issue id and then reversed, so the oldest issues stood on top and a newly finished
  one appeared at the very bottom.
- 213 issues without a `sprint:` were on no board that opens by default, among them new ones such as #9212.
- Issues stayed "in review" after their pull request had merged.

## Implementation Plan

- `website/dashboard/index.html`: one read of the measurement the homepage shows
  (`test262-standalone-ir-report.json`, WasmGC on the IR path) for score, age and commit, without a fallback to an
  older lane. "Done in 7 days" replaces the sprint number.
- `website/dashboard/load-issues.js`, split out of `build-data.js`: an issue without a sprint is current work; the
  completion date is part of the data; done issues are sorted by it.
- Close the issues in review whose title-cited feature, fix or performance pull request is merged and that name a test.

Acceptance: no request to the baselines repository; the newest finished issue is on top; the file the page reads is
one that `scripts/build-pages.js` publishes; `tests/issue-9301.test.ts`.

## Result

Checked in Chromium against the live results on 2026-12-25: 96.3 % measured 24 minutes earlier, 692 issues done in
7 days, #9216 (finished the same day) on top of Done. 28 issues moved from "in review" to "done", each with the pull
request that closed it. The rest stays open because no merged pull request names it, it has an open box, or it names
no test.

Removed on the way: four unused functions of the page, the second and third read of the same file, the unused
`data/runs.json` and two unused helpers of `build-data.js`.
