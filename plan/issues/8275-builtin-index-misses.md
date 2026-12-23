---
id: 8275
title: "Continue indexed property lookup on partial builtin functions"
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
related: [7580, 7739]
assignee: "ttraenkler/codex"
---

# Continue indexed property lookup on partial builtin functions

ES5 Function.prototype.apply accepts an array-like argument list. The Array
constructor itself has length one and no initial own property named "0".
Reading that argument used to trap on the partial builtin before reaching
Function.prototype.

- Check the live storage first. After an own miss on a known builtin function,
  use the realm's array index classifier to continue ordinary lookup.
- Preserve the named abort for unmodelled names and unrelated partial objects.
- Check strict receivers, an inherited getter, own shadowing and deletion
  against Node. Run the unchanged ES5 and ES2015 call, apply, bind and
  Object.create tests on both revisions.
