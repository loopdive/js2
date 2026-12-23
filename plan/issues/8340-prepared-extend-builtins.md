---
id: 8340
title: "Prepared IR path: a class that extends a realm built-in (duplicate of #8441)"
status: wont-fix
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
related: [8441, 8470, 8471]
---

# #8340 — duplicate of [#8441](8441-ir-class-extends-realm-builtins.md)

PR 8477 (#8441) does the same work and landed first in review. On a merge of it with PRs 8421, 8484 and 8413
(2026-12-22) no ES2026 file is left that waits for a class with a built-in parent alone; the two wrong answers of
`super(…)` found on the way are [#8470](8470-super-bound-parent.md) and [#8471](8471-super-fresh-object.md).
