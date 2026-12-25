---
id: 9609
title: "Calls of plain functions by their names go to typed bodies"
status: in-progress
sprint: current
created: 2026-12-25
priority: medium
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9045, 9582]
---

# #9609: calls of plain functions by their names go to typed bodies

`check(node)` hands an instance over as a dynamic value, and each access in `check` tests it. A method gets the same instance as a
typed reference (#9045), because only calls of members were looked at.

## Implementation Plan

`formOf` (`sealed-invocations.ts`) takes a name as callee too; `steadyCall` then asks what it asks for `Vector.prototype.add(a, b)`:
one function for good, found without an effect. No new way to lower a call or a body. The tests list calls by name apart
(`namedCalls`), so the lists of the older tests stay.

Acceptance: the answers agree with the engine on both backends; nothing measured gets slower.

## State (2026-12-25)

Built, not reviewed yet. Binary trees, milliseconds, best of 9: WasmGC 2.75 before, 2.54 now; linear memory 3.10 and 2.97. The scheduler,
shapes and planets are unchanged. Open: the independent review and the whole set of struct tests.
