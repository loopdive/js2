---
id: 7657
title: "Preserve dynamic value evidence through logical AND and OR"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: medium
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7618, 7338]
---

A logical AND or OR used as a value yields one of its operands. When both operands produce a dynamic value, the shared expression analysis can certify the result for the existing dynamic addition operation. This also lets the compiler lower the diagnostic string concatenation in both ES5 A2.4_T2 originals, where the left call throws before the right call runs. The Node agreement regression also exercises reachable concatenation of normal return values.
