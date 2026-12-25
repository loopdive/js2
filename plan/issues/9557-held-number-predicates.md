---
id: 9557
title: "Prepared path: a built-in called through a variable traps beside the text \"parseInt\""
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: compiler
goal: standalone-mode
related: [9162, 8928, 9296]
---

# #9557: isNaN and isFinite are missing from the families a realm holds

## Problem

```js
var define = Object.defineProperty, names = ["parseInt", "isNaN"], o = {};
define(o, "a", { get: function () { return names.length; } });
```

traps with `unreachable` on main `552b9ba5a`. TypeScript's own compiler does the same as it starts: it holds
`Object.defineProperty` in a variable and lists the texts "parseInt" and "isNaN".

The text "parseInt" makes the program hold the family `globalFunction`. Since #9162 the call of a built-in through a value
then compares its callee with `isNaN` and `isFinite` too. The realm holds a built-in that the program compares with only
where a row of `HELD_FAMILIES` lists it, and these two were in none, so asking for them is `unreachable`.

## Implementation Plan

`src/ir/program/native-realm-requirements.ts`: `GLOBAL_NUMBER_PREDICATES` joins the row of `parseInt` and `parseFloat`.
Quality: no new row and no second list of names. Accepted when the new row of the test of #9162 agrees with Node.

## Result

The program answers as in Node (last row of `tests/issue-9162-global-number-predicates-as-values.test.ts`), and TypeScript 5.9.3 starts again.
