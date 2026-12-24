---
id: 9020
title: "Prepared IR path: Object.setPrototypeOf of a function"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: functions
goal: node-compatibility
sprint: current
parent: 8802
related: [8167, 8211, 8368, 8976]
---

# #9020 — changing the [[Prototype]] of a function

## Problem

`Object.setPrototypeOf(f, …)` of a source function was a run-time abort. Node's library needs it where it loads:
`ObjectSetPrototypeOf(Buffer, Uint8Array)` in `buffer.js`, and `deprecate` and `promisify` in `util.js` for each function
they wrap. It was the next stop of Node's whole `util` program (2026-12-24).

The realm already holds such a link: a derived class's constructor keeps its heritage in its bag (#8167), and property
lookup and [[GetPrototypeOf]] follow it.

## Implementation Plan

- `dynamic-set-prototype.ts`: `ordinarySetPrototype` knows two kinds of link (`PrototypeLink`): the object's and the
  function's. Both take the same checks: current link, extensible, cycle. The function's may hold a function.
- `js.object.function-inherits`: the walk of `js.object.inherits`, from a function. Same body, one parameter, so the
  one that `instanceof` runs keeps its short step.
- What assumed that a function's links are fixed asks for `setsPrototypeOf`: `functionChainAnswer` (`instanceof`,
  `isPrototypeOf`) then walks the links, `bind` takes the target's prototype, an array operation reads `@@species`.
- `js.object.owns-read-only`: whether a function's `prototype` is read-only, which tells a class.

Acceptance:

- The programs in the test agree with node; programs without such a call compile to the same bytes.
- Code quality: no second copy of the checks; the store is the one of #8167.

## Limits, each a named run-time abort

- A class as the target: `super(…)` constructs the heritage of the definition, which is right only while its link stays.
- A built-in function as the target; a function as the new prototype of an ordinary object; a proxy as either.
