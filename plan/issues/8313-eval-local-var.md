---
id: 8313
title: "Keep pending references stable when direct eval creates a local var"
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
related: [7363, 7980, 8135]
assignee: "ttraenkler/codex"
---

# Pending references and new eval bindings

On e0e2d9636d7f the ES5 A6 simple and compound assignment selection passes
1/14. A standalone Prepared IR prototype passes 14/14 with Test262 b363f29d3c43
on 2026-12-21.

## Implementation Plan

Use the existing literal eval parser, site receipt and global binding checks.
Admit a single fresh var only in a sloppy activation with a straight-line
site. Keep the saved assignment reference. At the call introduce a fresh
cell visible to later lookups. Decline conditional execution, conflicting
bindings, nested capture, deletion and any possible replacement of eval.
Check original Test262 files and negative cases against ES5 reference semantics.

## Validation

2026-12-21, main 57b466a86970 and Test262 b363f29d3c43. All 14 ES5 A6 files
pass with verified IR execution, up from one. The 21 focused checks include
wrong-answer controls, strict ancestors, conditional calls, invalid declaration
syntax and global eval replacement. Node 25.9.0 fails the original A6 assertions
by resolving the write target again, so the expected values follow Test262.

Of 61 related tests, 60 passed. The lexical eval hashbang source inventory
assertion fails identically on the unchanged base.
