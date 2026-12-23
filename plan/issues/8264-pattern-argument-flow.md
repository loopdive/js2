---
id: 8264
title: "Respect dynamic parameter contracts inside destructured literal arguments"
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
related: [7354, 7928]
assignee: "ttraenkler/codex"
---

# Nested arguments of destructured parameters

A direct source function receives a single argument for its binding pattern.
A default value such as `[4, 5, 6]` can contextually type a nested array as
a tuple. The inferred tuple does not constrain the supplied array at runtime.

Apply the existing dynamic parameter contract to nested fields and elements
of the literal passed to a resolved declaration. Keep the existing checks
for typed boundaries. Do not infer the argument position across spread or
rest. Computed keys and initializers still run in source order.

## Validation

2026-12-21, standalone IR on 341c98131ffc0. The initial parameter-contract
experiment recovered all 16 failing object-pattern cases in ES2015 function
and generator declarations from the 104-file comparison. The final version
also guards spread and rest. Compare the larger matched selection before
merging. Check missing elements, explicit undefined, supplied falsy values
and evaluation of defaults against Node, including wrong-answer controls.
