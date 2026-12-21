---
id: 8310
title: "Bind class method super to its defining constructor or prototype"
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
related: [8309, 8167, 8124]
assignee: "ttraenkler/codex"
---

# Class method super references

On 2026-12-21, 33 of 82 ES2015 super cases passed on 3f6bff7729ee
(Test262 b363f29d3c43). A prototype passing the home to class methods
raised that to 46, with no lost passes.

## Implementation Plan

Use the existing class element home and the source callable trampoline
to supply a hidden home parameter for standalone methods and accessors.
Keep constructor heritage and generator self separate from the receiver.
Reuse the reference and arrow machinery of #8309. Preserve constructor
and unsupported reference refusals before admission.

Compare borrowed calls, prototype changes, strict writes, getters, setters,
arrows and static dispatch with Node. Check the same 82 cases and passing
ES5 and ES2015 controls. Keep the JavaScript host unchanged.

Quality acceptance requires one shared class home parameter rule for
class-values.ts and this-binding.ts. Keep the reference operations and
unsupported form checks in literal-super.ts with no duplicate dispatch.

## Validation

The 82-case run on the reviewed implementation passed 46, up from 33
on #8378. All 13 additions were verified IR with no lost passes. A
separate integration run with #8296 passed 60, up from 47. The remaining
failures include constructor references, eval and strict method calls.
The pre-review implementation retained all 485 verified passing controls
(38 ES5 and 447 ES2015). Review added computed static Function prototype
coverage and shared the hidden parameter decision between both ends.
