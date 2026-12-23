---
id: 8498
title: "An update of an undeclared name is refused where the program holds the global object (Prepared)"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Backlog
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8251]
---

# #8498 -- An update of an undeclared name is refused where the program holds the global object (Prepared)

## Problem

`hit++` on a name nothing declares must throw a ReferenceError when it runs, and nothing when it does not. Main
b8631823f1 does that in most programs. It refuses the whole program where the name may be a property of the global
object, for example because the program makes a Proxy:

```js
new Proxy({}, { get(t, k) { hit++; } });
```

"increment/decrement of undeclared "hit"". `lowerUnboundUpdate` (`src/ir/from-ast.ts`) knows only the reading
"unresolvable"; the reading "property of the global object" (`classifyIdentifierRead`) falls through to the refusal. The
same function serves `hit += 1`.

It costs one test262 file: `staging/sm/Reflect/apply.js` (line 25, in a getter that must not run).

## Implementation Plan

- Not measured yet: how many files of the corpus stop with this text or with "compound assign to undeclared identifier".
- `lowerUnboundUpdate` answers the global-object reading with the get, the operator and the set of that property, a
  ReferenceError where it is absent. `lowerCarrierCompound` over a member reference is the existing path for a script
  variable that is a property; the plan is to reuse it.
- Quality criterion: both callers keep the one function.
