---
id: 9427
title: "Prepared: a built-in function used as a getter or setter stops at a bare unreachable"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: property-accessors
goal: ir-full-coverage
related: [8903]
---

# #9427 — a built-in function as an accessor

## Problem

Found by Session E (2026-12-22..24), rechecked on main `2ccbcec4f1` (2026-12-25), Prepared path, standalone,
test262 runner options (`scriptGoal`, `deferTopLevelInit`), Node 22.23.5:

```js
var o = {};
Object.defineProperty(o, "x", { set: Math.abs, configurable: true });
print("defined");
o.x = 1;          // node: runs Math.abs(1); here: RuntimeError: unreachable
print("written");
```

| Program | node | Prepared path |
|---|---|---|
| `set: Math.abs`, then `o.x = 1` | `defined`, `written` | `defined`, then `RuntimeError: unreachable` |
| `get: Math.random`, then `typeof o.x` | `number` | `RuntimeError: unreachable` |
| `{ set: Object, get: Number }`, write then read | `0` | `RuntimeError: unreachable` |
| `set: Array.prototype.push.bind(arr)` | `1:7` | agrees |

The define succeeds; the call of the accessor stops. The trap is a bare `unreachable`, not a named abort, so the
runner cannot tell it from a miscompile. A bound function as the accessor works.

## Implementation Plan

To be written by the owner. First find which call path the accessor call takes for a realm function value
(`Math.abs` read as a value) and why it lands in an arm with no body; reuse the call of a held built-in that ordinary
calls already use, no second dispatch.

Acceptance:

- The four programs above equal node.
- Where a built-in cannot be called this way yet, it stops with a named abort, never a bare `unreachable`.
- Quality: one call path for a function value of the realm, whether called directly or as an accessor.
