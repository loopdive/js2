---
id: 8252
title: "Recognize parenthesized identifier updates in IR"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [4208]
assignee: "ttraenkler/codex"
---

# Preserve binding identity through parentheses on updates

The IR entry rejected ++(y) and (y)--. Several independent write scans
also missed these updates, potentially preserving stale storage and type
assumptions. Share the existing identifier-write classification across
those scans. Lower parenthesized identifiers with the original identifier
and update expression, preserving the distinction between old and new values.

## Validation

- Standalone IR, f9677646b9054, 2026-12-21. The same 199 ES5 and ES2015
  ASI and update files improved from 184 to 188 passes. The four gains are
  verified ES5 target-cover-id cases with no losses.
- Combined locally with #8332 all 187 ES5 and 12 ES2015 cases pass.
- Binding write and #4208 tests passed (48), plus Node agreement for nested
  parentheses, numeric conversion, local and script bindings and both results.
