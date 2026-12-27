---
id: 10034
title: "A var that a skipped case declares is undefined in the next case"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: switch
goal: ir-full-coverage
related: [9687, 7354, 10003]
---

# #10034 — A `var` that a skipped `case` declares is undefined in the next one

## Problem

```js
function f(x) { switch (x) { case 2: var y = x; case 3: return y; } }
f(3); // undefined in JavaScript, 3 in js2 (null for an object)
```

Reported for a recursive function of an npm package. Older than the object layouts.

## Cause

`function-hoisting.ts` puts a `var` at the start of the function where a reference lies outside the statement that
from-ast binds it in. For a clause it took the whole `switch` as that statement. But a jump to a later clause skips the
declaration, so the name had no value of its own there and took what the lowering found.

## Implementation Plan

- `bindingContainer` answers the clause itself. A reference in another clause then counts as outside, and the existing
  hoisting gives the name its slot. One special case is removed, nothing is added.
- `let` and `const` do not go through this code. References inside one clause keep their direct binding.
- A row of `issue-8857-sloppy-record-sites.test.ts` named the exact call of a sloppy `this` read. Since #10003 that is
  the shared read in front of the same Get, so the row accepts either and still demands exactly one.
- **Quality:** no new branch or helper.

## Result

`tests/issue-10034-var-of-a-skipped-clause.test.ts` compares thirteen shapes with node.
