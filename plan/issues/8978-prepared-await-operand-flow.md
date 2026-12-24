---
id: 8978
title: "Prepared IR path: the operand of `await` is checked as a flow of its own"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-e
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: bug
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
related: [7354, 8415, 8622]
---

# #8978 — the operand of `await` is checked as a flow of its own

## Problem

Four `built-ins/Array/fromAsync` test262 files end in the abort body "a dynamic value flows into any without a
conversion (AwaitExpression)": `this-constructor`, `this-constructor-operations`,
`this-constructor-with-readonly-elements` and `this-non-constructor`. All reassign a `let`:

```js
let result = await Array.fromAsync.call(thisValue, [1, 2]);
result = await Array.fromAsync.call(thisValue, { length: 1, 0: 7 });
```

The same refusal stops `Math.abs(await p)`, `"a".concat(await p)`, `array.push(await p)` and a store of `await p` into a
field or a variable that held a number, where `p` is dynamic.

## Cause

`refuseImplicitDynamicFlows` (`src/ir/dynamic/source-dynamic-contracts.ts`) checks each dynamic expression against its
contextual type. For the operand of `await` that is the type of the place the result goes to, or a promise of it. The
operand does not flow there: `await` takes any value and yields the settled value as the carrier, and the `await`
expression is itself a dynamic expression the same rule checks. The operand was refused where the result is admitted.

In the four files the contextual type is the checker's error type (the lib of the file has no `Array.fromAsync`), which
prints as `any`. That is why the message reads "into any".

## Implementation Plan

- One arm in `passedOn`, the list of the parents whose flow counts instead of the operand's: `ts.isAwaitExpression`. No
  new helper. The comparison with `any` stays as it is.
- Acceptance, correctness: the four files pass, no file of the async and `Array.fromAsync` directories is lost, a typed
  place that cannot take a dynamic value still refuses it.
- Acceptance, quality: the change is one arm beside its siblings.

## Result

Own runs of 2026-12-24 on main 6e6e76c181, Prepared path:

- The three shapes in the test print what Node prints. They ended in the abort body before.
- Ten programs with `await p` in a typed place (field, `Math`, string and array methods, arithmetic, conditions, index,
  default): nine print what Node prints, four of them only with this change. The tenth, an async function annotated
  `Promise<number>`, is refused at compile time, before and after.
- `const r: number = await p` is refused by from-ast, before and after: "local 'r' annotated as f64 but initializer is dynamic".

