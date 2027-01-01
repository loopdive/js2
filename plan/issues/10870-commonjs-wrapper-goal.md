---
id: 10870
title: "Preserve CommonJS wrapper strictness in prepared Node ES programs"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10409, 10851, 10863]
---

# CommonJS code in the ES launcher

## Implementation Plan

- Inventory the pinned es-module .mjs tests with loadTestGraph. Of 138
  in scope, 13 report a CommonJS dependency without a strict directive.
  In five this is the only graph concern. Measure those five unchanged
  on Node v24.24.0 and in the prepared runner before and after the change.
- Keep the Node wrapper's parameter list, receiver, cache, resolution and
  function-body semantics. Use the compiler's support for separate scripts
  to avoid making the ES launcher's strictness apply to each file.
- Test sloppy receivers and mapped arguments next to strict controls in
  tests/issue-10409-node-es-modules.test.ts. Retain diagnostics wherever
  the runner cannot preserve the original goal. Check existing strict
  programs for unchanged output and compare graph construction cost.
