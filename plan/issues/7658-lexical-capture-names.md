---
id: 7658
title: "Exclude property names from lexical closure captures"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: easy
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7354, 6992]
---

A getter reading or deleting `this.x` could allocate a capture of an enclosing local named `x`. Reuse the shared identifier-reference predicate in direct capture discovery. The prepared-accessor regressions exercise a mutable outer local, a function-valued outer local and a genuine lexical read. Fifteen original ES5 update and compound-assignment cases still require dynamic reference resolution through `with`.
