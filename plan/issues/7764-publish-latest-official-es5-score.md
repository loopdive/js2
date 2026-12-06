---
id: 7764
title: "Show the latest landed ES5 standalone IR measurement in the path comparison"
status: done
sprint: current
created: 2026-12-03
completed: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: website
goal: ir-full-coverage
depends_on: []
---

The existing merge gate measures ES5 and publishes a complete file ledger. The December 3 measurement on main at 21f42b0992 records 4,657 host-free passes in 9,029 files. The path-comparison row was reading only the last full-corpus run.

Read the newer official edition row from its validated IR envelope for an exact ES5 selection. Show the corresponding commit and date. Keep cumulative multi-edition figures and strict estimates tied to one full run. Retry the observed HTTP/2 stream cancellation that interrupted Pages run 47154755396 while fetching historical measurement metadata.
