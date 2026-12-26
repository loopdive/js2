---
id: 9684
title: "Prepared path: published arguments travel as operands"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7562, 9296]
---

# #9684: published arguments travel as operands

## Problem

The receiver, the count of the arguments and the further arguments of a call are three globals. `liftInvocationContext` turns
them into operands, but gave up on the whole module where one function publishes the count for a direct call of a function that
reads `arguments` or a rest parameter (#7562). TypeScript's compiler has such calls, so each of its method calls saved and
restored the three globals.

## Implementation Plan

- `published-arguments.ts` (new): `inlinePublishers` puts the bodies of the publishing helpers in place of their calls.
  `publishedCalls` finds the call that takes what was published right before it. Where something else could use the two values,
  the count and the further arguments stay globals, as before.
- `planInvocationContext` treats such a function as a source of the state: its callers owe it nothing.
- `usesAfterCall` asks the adapters alone. Elsewhere nothing reads the state after a call, because whoever calls a reader
  publishes for it first, and the reader of the count traps on one that was taken already.

Acceptance: `tests/issue-9684-published-arguments.test.ts` agrees with node, and `tests/prepared-invocation-context.test.ts` stays
green. Code quality: one constant sequence (`consumed`) for both kinds of callee that take the state.

## Result

TypeScript 5.9.3, scan, parse and bind: 638 ms before, 628 ms after (median of four processes, alternating, 2026-12-26).
