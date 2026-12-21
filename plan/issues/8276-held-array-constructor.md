---
id: 8276
title: "Invoke the saved Array constructor through a value in standalone IR"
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
related: [7352, 7739, 8142]
assignee: "ttraenkler/codex"
---

# Call Array through its runtime identity

ES5 Function.prototype.bind/15.3.4.5-2-8 passes the Array constructor to
bind. Calling that bound value trapped in the builtin caller on c53d84dd69037.

- Record Array references that escape or use a Function prototype invoker.
  Dispatch the saved identity for calls and construction.
- Use the actual vector length. A single number denotes an array length,
  a single non-number is an element, and every other arity defines the
  supplied values as own data properties without invoking inherited setters.
- Check empty and sparse arrays, explicit undefined, invalid lengths,
  replacement callees, bound arguments, construction and inherited setters
  against Node. Replace the stale abort expectations for Array and the
  already implemented Number call with executable result checks.
