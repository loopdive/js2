---
id: 8368
title: "Prepared IR path: %AsyncFunction.prototype% on an async function's chain (§27.7.3)"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
depends_on: [8333]
related: [8333, 8038]
---

# #8368 — an async function's [[Prototype]] is %AsyncFunction.prototype%

## Problem

Since #8333 an async function runs on the Prepared path, but its function object is an ordinary function's: its
[[Prototype]] is %Function.prototype% where §27.7.3 says %AsyncFunction.prototype%. A program that asks sees a wrong
answer, with no refusal:

| program (`var f = async function () {}`) | node | Prepared (branch of #8333, 2026-12-21) |
| --- | --- | --- |
| `Object.prototype.toString.call(f)` | `[object AsyncFunction]` | `[object Function]` |
| `f[Symbol.toStringTag]` | `AsyncFunction` | `undefined` |
| `Object.getPrototypeOf(f) === Function.prototype` | `false` | `true` |
| `f.constructor === Function` | `false` | `true` |

Found by the adversarial review of #8333 (finding S4). In the 510-file guard census of #8333 two test262 files fail
on it (`built-ins/AsyncFunction/*`).

## Implementation Plan

As #8038 did for generator functions (`GENERATOR_FUNCTION_PROTOTYPE_ID`, `holdsGeneratorFunction`):

- catalog rows %AsyncFunction% (not callable as a source compiler: its call is the named refusal the `Function`
  constructor has) and %AsyncFunction.prototype% with `constructor` and `@@toStringTag`, appended after the last row;
- the function-object creation of an async function (`dynamicFunctionObject` for the `asyncFunction` family) takes
  %AsyncFunction.prototype% as its [[Prototype]], the way a generator function's takes %GeneratorFunction.prototype%;
- held only where the program has an async function (the `asyncFunction` realm family of #8333).

**Acceptance:** the four rows above print as node; a program without an async function is byte-identical;
`built-ins/AsyncFunction/*` measured before and after with the census.
