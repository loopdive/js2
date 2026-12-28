---
id: 10332
title: "Explain partial Node.js support and show results in an HTML report"
status: done
assignee: ttraenkler/codex-node-compatibility-report
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: high
task_type: docs
area: website
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10302, 10294]
---

# Node.js compatibility report

## Implementation Plan

Explain the limits of the port on the homepage. Link to a static HTML
report that shows how js2 compiles Node code, when a host is needed and
which APIs are missing. Replace the CSV with tables of all 52 files,
each linked to its source at the revision used for the test run.

## Verification

`tests/issue-10302-node-compatibility.test.ts` checks the report link,
both totals against the rows and the Windows-only skip. Verify that the
report works at desktop and phone widths and each row matches the
original run.
