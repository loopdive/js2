---
id: 8289
title: "Dispatch Math.atan2 through a saved function value in standalone IR"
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
related: [7666, 7895]
assignee: "ttraenkler/codex"
---

# Math.atan2 through function values

The Prepared path already has a binary atan2 implementation. A call through a saved reference can instead reach the unsupported realm caller. Use the existing identity dispatch with the arity and intrinsic from NUMERIC_MATH_METHODS. Convert y and x in order after argument evaluation. Leave the existing selector positions unchanged.

## Validation

2026-12-21, main 5c4eaaf2ff97, Test262 b363f29d3c43. Check the ES5 and ES2015 atan2 and sin directories with the ES5 S13.2.1_A5 closure cases. The new pass is S15.8.2.5_A1. The derivative closure still needs the unavailable standalone sine provider. Keep it outside this change. Compare saved calls with Node including missing arguments, signed zero, extra arguments and conversion order.
