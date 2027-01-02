---
id: 11079
title: "The website's application results were updated by hand"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci
goal: performance
related: [9171, 9435, 10056]
---

# The website's application results were updated by hand

The performance page shows Zod and the JSON API as failed ("WebAssembly exception") on WasmGC and linear memory. That
report is from 28 December 2026. On 2 January 2027 both pass on main: `benchmarks/applications/run.mjs --verify` here
(1,000 and 10,000 outputs equal to Node's on both targets), and all seven programs in the full measurement on GitHub (run
53262245509, 28 minutes). Nothing had put a new report on the page: its README asked for a copy by hand.

## Implementation Plan

- `benchmark-refresh.yml` gets a job `applications` beside `octane`, with the same rule: optional, in parallel, and the
  last result stays with its date if the job fails. One step selects both results.
- The report moves to `benchmarks/results/applications.json`, where the other refreshed results are, and is one more
  file of the published set (`scripts/benchmark-lifecycle.mjs`). `run.mjs` checks it against today's
  programs and inputs; the published set only asks for an answer per row, because the last report can be older than those.
- The set of files has a new version. Until the first refresh with it, Pages uses the committed files
  (`benchmark-site-measurements.mjs`) and does not fail on a run from before.
- Acceptance: a refresh on main publishes a report of its own commit, and a failed job leaves the last one.

## Result

`tests/issue-9171-benchmark-refresh-publishes.test.ts` runs the selecting step for both files,
`tests/benchmark-lifecycle.test.ts` packages the report and has the run from before.

Not shown before the merge: a refresh on main with the new job.
