---
id: 8412
title: "Prepared IR path: `var [c] = yield 1` throws an internal error out of `compile`"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8038, 8333, 8386]
---

# #8412 — a suspension as the initializer of a binding pattern

## Problem

`function* g() { var [c] = yield 1; }` does not refuse and does not compile: `compile` throws
`IrProgramDriverInvariantError: missing-value-definition: value 8 is live into the entry state`
(`src/ir/analysis/async-plan.ts`). Found by the review of #8386; reproduced on main `adcc447cba` with

```js
function* g() { var [c] = yield 1; print(c); } var i = g(); i.next(); i.next([5]);
```

An async function expression with `var [c] = await [1]` throws the same error. An async generator compiles, and its call
then stops at a run-time abort (`unreachable`); its cause was not looked into.

## Implementation Plan

To be written by whoever takes it, starting from why the value the pattern reads is live into the entry state: find
where it is defined, and why the state graph (`src/ir/async/suspending-state-graph.ts`,
`async-linear-prepare.ts`) does not keep it across the suspension. A program with it must run as node does, or be
refused by name.

**Acceptance.** The program above, and the same with an object pattern, `await` and an async generator, print as node.
