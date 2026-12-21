---
id: 8238
title: "Isolate strict direct eval declarations in fresh activations"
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
related: [7363, 8236]
assignee: "ttraenkler/codex"
---

## Strict direct eval

ECMAScript strict eval owns a fresh variable environment, including when
strictness comes from its caller. The previous provider for isolated caller
activations excludes strict eval. Global var publication would be incorrect.

For discarded calls with a proven direct eval identity, run simple declarations
inside a strict function expression in a called source. Preserve the actual text
and line break before the closing brace. Retain the lexical source receipt,
early error checks and global mutation checks. Restrict initializers to numeric
literals and function bodies to empty bodies or parameter returns. Calls with
observable completion, free reads, effects or a shadowed callee stay outside
this rule.

## Verification

Run the strict declaration controls against Node and strict Prepared execution.
Compare the same 27 direct eval var-env Test262 files on the parent and branch.
Check the joint outcome with the independent non-strict lexical conflict rule.
