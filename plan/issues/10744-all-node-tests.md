---
id: 10744
title: "The website shows all of Node.js's own tests instead of one in five"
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
related: [10648, 10740]
---

# All of Node.js's own tests

Thomas, 31 December 2026: test all Node.js unit tests, on runtimes.js.org too.

## Implementation Plan

The measurement is in the repository of runtimes.js.org (`fork/node`), which
changes there from every fifth test file to all of them. JS² needs hours for
these, so its newest result can be older than the list of tests beside it.
Each engine's entry now names the version of Node.js and the share of the
tests that it ran.

- `scripts/node-compat-history.mjs` reads both from the entry of JS² instead of
  comparing its totals with that list. An entry without them is one of a
  sample that the history already has.
- `website/components/node-test-results.js` plots all runs of one Node.js
  version, samples and full runs, and says since when all files run.

## Verification

`tests/issue-10648-node-compat-history.test.ts`.
