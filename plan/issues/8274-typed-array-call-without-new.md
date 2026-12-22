---
id: 8274
title: "Throw TypeError when a numeric TypedArray constructor is called as a value"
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
related: [7978, 8142, 8228]
assignee: "ttraenkler/codex"
---

# Calls to numeric TypedArray constructors through values

Calling a constructor obtained through an array index or a function argument
could reach the unknown built-in trap. ES2015 requires a TypeError when the
call has no newTarget, independent of the number or type of its arguments.

## Implementation Plan

Register the numeric TypedArray constructors in the held [[Call]] ladder
by identity when the realm holds the family. Leave them constructible and
keep the existing element-based dispatch for new. Reuse the family call
algorithm so argument expressions are evaluated, but a source length getter
is never invoked by a call that must throw.

## Verification

- Compare detached calls, explicit receivers, argument effects and successful
  construction with Node, including an intentionally wrong result control.
- On 4d07433674d0c, the five ES2015 undefined-newtarget cases went from
  zero passes to five verified standalone IR passes.
- Across the 60 matched cases ES5 stays at 37/37 and ES2015 rises from
  18/23 to 23/23. All 17 unit tests passed including the new Node comparison.
