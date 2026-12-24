---
id: 8497
title: "A property after a getter that only throws is refused as a value of type void (Prepared)"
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
related: []
---

# #8497 -- A property after a getter that only throws is refused as a value of type void (Prepared)

## Problem

On main b8631823f1 the Prepared path refuses this program, which node runs:

```js
var s = { get a() { throw 1; } };
s = { a: {} };
```

"a dynamic value flows into void without a conversion (PropertyAssignment)". The checker infers `void` for a getter that
never returns, so the second literal's property has that type as its contextual one. The rule in
`source-dynamic-contracts.ts` that looks for a value entering a typed position reads it as a typed target.

It costs one test262 file: `built-ins/String/prototype/replaceAll/searchValue-replacer-method-abrupt.js`.

## Implementation Plan

- Not measured yet: how many files of the corpus stop with "flows into void".
- First step: whether a contextual type `void` ever names a slot with a representation of its own. If not, the rule
  treats it as it treats `any`, for every parent kind, not only for a property.
- Quality criterion: a change of the one condition, no case for getters.
