---
id: 8450
title: "Prepared IR path: a binding that starts at null takes an untyped value"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: lexical-bindings
goal: ir-full-coverage
sprint: current
related: [7354, 8486]
---

# #8450 — `let t = null; function f(x) { t = x; }`

## Problem (measured on main eb67fb97e8)

This refuses the function or the whole program: "a dynamic value flows into any without a conversion
(BinaryExpression)". The rule lets a dynamic value flow into `any`, but it compared the type with the one object
`getAnyType()` returns. TypeScript gives a binding without an annotation that starts at `null`, `undefined` or nothing
another object, its evolving `any`. In a function's body, where the checker does not follow the assignments, that is
the type of the target.

The pattern is common in ordinary code: a value kept from a callback, the resolving function of a promise, a setter's
last argument. 4 of 18 such programs ran. In the Prepared run of the whole corpus (`ir-all.jsonl`, 2026-12-21) 83 files
name this refusal first.

## Implementation Plan

`refuseImplicitDynamicFlows` in `src/ir/dynamic/source-dynamic-contracts.ts` asks the type's flag instead of its
identity. The storage needs nothing: such a binding is dynamic already, as the module and local rules read the same
flag or the stores.

#8486 planned a conversion at `await` and `yield` for the async files with this message. It cured none of them (0 of 21
won), since the expression that carries the value was not the cause.

Quality criterion: no new rule and no list of shapes; the one check becomes right.

## Acceptance

Each such program agrees with node or is refused for another named cause; nothing that ran changes.

## Result

RES
