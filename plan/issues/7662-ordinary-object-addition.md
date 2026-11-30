---
id: 7662
title: "Use ordinary object conversion for object literals in addition"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: medium
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7619, 7657]
---

A Prepared ordinary object needs the same default-hint ToPrimitive for addition whether it is written inline or first assigned to a variable. Reuse the ordinary-object proof when selecting the result carrier and box the literal before passing it to the existing dynamic addition operation. Boxing preserves the object until both operands have been evaluated.
