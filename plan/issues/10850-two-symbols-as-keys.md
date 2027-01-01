---
id: 10850
title: "A property under one symbol is read under another"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: critical
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
related: [10719]
layer-budget-allow-middle:
  count: 3
  reason: "2027-01-01: wrong answers on main; the one exclusion and the define that keeps its meaning"
---

# #10850: A property under one symbol is read under another

## Problem

```js
var a = Symbol(), b = Symbol();
function test() { var o = {}; o[a] = 1; return o[b]; } // 1 instead of undefined
```

The object flow has one key for all symbols (`SYMBOL`) and says so. Since #10719, `namesOf` (`src/ir/classes/general-uses.ts`) gives
an access with a computed key a field where the flow knows all names that the key can have, and `canNameSlot` took the key of all symbols
for such a name. So every symbol got the same field. `this[a] = v; this[b] = v + 1` in a class had one field as well.

## Implementation Plan

- `canNameSlot` (`property-values.ts`) answers no for `SYMBOL`. The constant moves there from `objects.ts`, next to the predicates on keys.
- A define under a symbol stays a store for the flow (`getsAsProperty`), as before: a read under a symbol can already give `undefined`.
- Correctness: the programs of `tests/issue-10850-two-symbols-as-keys.test.ts` answer as in Node.
- Quality: one predicate decides what has a field; only `getsAsProperty` names symbols besides it, as a define is no field.

## Result

Such an access is general again, as it was before #10719, so a class whose code uses one on its instances has no struct. To give each
symbol a field of its own, the flow would have to tell symbols apart. That is not part of this change. All eight programs of
`check:speed` (Octane, Acorn) compile to the same bytes as on main ff657ff22f.
