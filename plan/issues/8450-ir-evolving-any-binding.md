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

Measured on main 6609241946 with and without the change, 2026-12-22, one job, the whole-assembly harness:

- The 83 files: 0 → 10 pass, none lost. Before, 82 of them did not compile. The other 73 show their next blocker: 43
  call `Function(…)` with dynamic code (the harness helper for resizable buffers), 23 stop where a built-in is called
  that the realm lacks or cannot call (iterator helpers mostly), one has an optional call, and 6 throw because
  `windows`, `chunks` or `ShadowRealm` code is missing. None continues with a wrong value.
- With the async stack below it, 20 of the 21 `for await` and async generator files with this refusal pass.
- 389 ordinary programs against node: 66 and 66, none changed. They hold no such binding.
- 47 programs written for it, also about typed slots beside such a binding (numbers, strings, arrays, captured,
  `const`): 13 → 40 agree with node, none lost. The other 7 are refused for another cause: a write to a `const`,
  `??=`, `arguments` as an object, a captured binding, and a typed `let` or `const` of the script that takes the value.
- The 805 rows of `scripts/prepared-byte-identity.mts` are unchanged.
