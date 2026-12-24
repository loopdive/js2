---
id: 9102
title: "A nested or object pattern in a for-of head may shadow an outer name"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8322, 7839]
assignee: "ttraenkler/npm-corpus"
---

# Nested and object patterns in a for-of head

`minimatch` (a package eslint loads) holds, inside a function with an outer `t`:

```js
for (let [t, [n, r]] of Object.entries(classes)) if (glob.startsWith(t, at)) …
```

A head that hides an outer name was admitted only as a flat array pattern. Every other pattern refused the program
("for-of default may observe an uninitialized binding"), with or without a default.

## Implementation Plan

- New `src/ir/bindings/binding-evaluation-order.ts`: `readsPendingName` walks a binding in evaluation order (computed
  key, default, nested pattern) and answers whether an expression reads a name that is not bound yet. The walk existed
  for parameters (`readsParameterInTdz`); it moves here, and both callers use it.
- `src/ir/bindings/for-of-lexical.ts`, `orderedDefaults`: takes any pattern. A direct `eval` refuses, as before.
- Nothing changes for a head that reads a name too early (`{ x = n, n }`, `{ [n]: q, n }`): it still refuses. A closure
  in a default refuses likewise, since it may run too early.

Acceptance: the shapes below print what Node prints, and the refusals of `tests/issue-8322-for-of-lexical.test.ts` stay.

## Result

minimatch's bracket expressions compile. A head that hides a `var` of its function is #9095. Tests: `tests/issue-9102-for-of-nested-heads.test.ts`.
