---
id: 8272
title: "Continue TypedArray primitive conversion after an own symbol miss"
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
related: [8070, 8187]
assignee: "ttraenkler/codex"
---

# Continue primitive conversion on TypedArray instances

The set operation copies the expected values. Converting the result for an
assertion message can then abort at the partial %TypedArray.prototype% row
because its string shape says nothing about well-known symbols.

## Implementation Plan

Record the initial absence of @@toPrimitive on this specific prototype
(ECMA-262 §23.2.3). After the live descriptor lookup misses, compare the
well-known key by identity and let lookup continue on the prototype chain.
Keep the existing trap for unmodelled keys. Leave calls, throws, fallback
conversion and the copy algorithm to their existing owners.

## Verification

On 4d07433674d0c and Test262 b363f29d3c43, 29 selected standalone IR cases
cover TypedArray set values, Object.prototype.valueOf and Symbol.toPrimitive.
ES5 stays at 18/18 and ES2015 rises from 6/11 to 10/11. All four gains are
set cases. The cross-realm Symbol.split compile error is unchanged.

The Node comparison fails on the base and passes with the fix. It checks
conversion, an inherited getter with the original receiver, the default hint,
abrupt completion and deletion, including an intentionally wrong answer.
