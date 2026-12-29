---
id: 10351
title: "Keep the Node.js compatibility note short"
status: done
assignee: ttraenkler/codex-node-compatibility-note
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
related: [10332]
---

# Short Node.js compatibility notice

## Implementation Plan

Use one short work-in-progress notice on the homepage and the report.
Keep the results, date, sample and Windows skip visible.

## Verification

`tests/issue-10302-node-compatibility.test.ts` checks the same notice
appears on both pages and verifies the counts against the file tables.
