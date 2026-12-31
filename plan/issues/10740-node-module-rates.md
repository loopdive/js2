---
id: 10740
title: "Show the pass rate of each Node.js module on the website"
status: done
assignee: ttraenkler/claude
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: high
task_type: feature
area: website
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10648]
---

# Pass rate of each Node.js module

## Implementation Plan

The published results already count passed and tried tests for each area, the
first word of a test file's name. `scripts/node-compat-history.mjs` added them
up and dropped them. It keeps them now as `areas`, for rows whose areas add up
to their own figures.

`website/components/node-module-rates.js` assigns the areas to modules
(`child` to `child_process`, `event` to `events`) and lists each module with
its counts and rate below the gauge. Areas that belong to no module, such as
`debugger` or `permission`, share the last row. `<node-test-results>` hands the
areas of the newest run over, so the homepage and the report page both show
the list. A run without areas shows no list.

## Limits

The areas come from file names only. The source merges `whatwg`, `webstreams`
and `webcrypto` into one area, shown as Web APIs. The sample takes one in five
files, so small modules have only a few tests.

## Verification

`tests/issue-10648-node-compat-history.test.ts` checks the data and the list.
Chromium rendered both pages with the published run of 30 December: 226 of 705
files, at 1280, 1100 and 390px.
