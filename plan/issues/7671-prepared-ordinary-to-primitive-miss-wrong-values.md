---
id: 7671
title: "Prepared IR path: OrdinaryToPrimitive answers \"[object Object]\" where node throws or answers otherwise"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7574, 7580]
---

# #7671 — wrong values in the `js.object.has`-miss path of OrdinaryToPrimitive

## Problem
Two programs give a **wrong value** on main (hard rule: never a wrong value). Both go through `src/ir/program/ordinary-to-primitive.ts:ordinaryToPrimitive`, in the branch that answers `"[object Object]"` when a `js.object.has` lookup misses and the program does not hold the Object family.

| Program | node | Prepared path |
|---|---|---|
| `var a = Object.create(null); var o = Object.create(a); String(o)` | TypeError | `"[object Object]"` |
| `delete Error.prototype.toString; String(new Error("x"))` | `"[object Error]"` | `"[object Object]"` |

With `var O = Object;` in front (the family is held) the second answers correctly and the first refuses. Found by the round-3 reviews of #7574 and #7580 (2026-11-28); present on main before those changes.

## Acceptance
- Both programs answer as node, or refuse / take the run-time abort — never a wrong value.
- The miss path never invents `Object.prototype.toString`: it follows the real prototype chain (null-prototype chains of any depth end in TypeError; a deleted method falls through to the next one on the chain).
- Programs that do not reach the miss path are byte-identical to main.
