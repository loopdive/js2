---
id: 8826
title: "Prepared path: Number.parseInt(…) and Number.parseFloat(…) are the global functions' calls"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [7697, 8400, 7564, 7350, 8213]
---

# #8826 — `Number.parseInt(…)` and `Number.parseFloat(…)` on the Prepared path

## Problem

§21.1.2.12-13 make `Number.parseFloat` and `Number.parseInt` the global functions of those names. The Prepared path
runs `parseInt(s, 16)` (#7697), but `Number.parseInt(s, 16)` stops: "Number.parseInt is not reachable on this path yet
(#7350 B3bc)". It stops the npm package css-what.

Measured 2026-12-23 on main `3151f56d15`: `function b(s) { return Number.parseInt(s, 16); }` is an abort body; the same
function with `parseInt` answers 255.

## Implementation Plan

- **Where**: `src/ir/realm/realm-static-call.ts`, beside `realmMathPlan`, whose question it repeats for `Number`: a
  call of a member off the unchanged global, which folds while no write may reach the member (`foldsBuiltinMember`).
  `numberStringFunctionCall` answers the function's name; `tryLowerRealmStaticCall` lowers it.
- **Reuses**: `lowerRealmStringFunctionCall`, the lowering of the global functions' calls. No second conversion, no new
  contract.
- **One predicate for both folds**: `answersRealmNumber` (a `Math` method's call or one of these) replaces the three
  tests of `realmMathPlan`: the receiver read that needs no realm value, the operands taken as carriers, and the
  provenance rule that the call answers a number.
- **Not here**: the member read as a value (`var p = Number.parseInt`, #8213), an optional or a spread call. They keep
  their refusal by name.

## Acceptance criteria

- Results, conversion order and argument evaluation equal node's; a written, defined or shadowed member is not read past.
- Programs without such a call keep identical bytes.
- Quality: no lowering of `parseInt` outside `lowerRealmStringFunctionCall`, whose `String(v)` conversion moves from a
  parameter to the lowering host beside its siblings, so `from-ast.ts` shrinks.

## Result

`tests/issue-8826-number-static-parse.test.ts` compares each program with node.
