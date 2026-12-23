---
id: 8133
title: "Prepared IR path: a bound function's [[Prototype]] is its target's (bound generator functions answer Function.prototype)"
status: ready
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8130]
---

# #8133 — A bound function's [[Prototype]] is its target's

## Problem

§10.4.1.3 BoundFunctionCreate step 2: a bound function's [[Prototype]] is `targetFunction.[[GetPrototypeOf]]()`. On the
standalone Prepared path a bound function's [[Prototype]] is always Function.prototype. With #8130 a generator
function's [[Prototype]] is %GeneratorFunction.prototype%, so for `function* g() {}`:

| program | Node | Prepared |
|---|---|---|
| `Object.getPrototypeOf(g.bind(null)) === Object.getPrototypeOf(g)` | `true` | `false` |
| `Object.prototype.toString.call(g.bind(null))` | `[object GeneratorFunction]` | `[object Function]` |

A silent wrong answer; it was already wrong on main `da995e6f7` before #8130 (found by #8130's adversarial review,
probes `gen3.mjs`/`gen4.mjs`).

## Implementation Plan

To be written before code: measure which test262 files reach it, then let the bound-function record carry the
target's [[Prototype]] at creation (the kernel's `sourceClosurePrototype` answers it for a source closure) or, where
the target's [[Prototype]] is not known, end at the run-time abort.
