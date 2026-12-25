---
id: 9630
title: "Object(proxy) ends the program"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: Proxy
goal: ir-full-coverage
related: [8039, 8752, 9333]
---

# Object(proxy) ends the program

## Problem

`Object(p)` and `new Object(p)` of a Proxy stop with "call of a Proxy" on the Prepared path: `dynamicObjectConstruction` asks a kind chain that
does not say what happens with a proxy, so the chain aborts. A proxy is an object, so the answer is `p` itself. Three files of `intl402` hand
a proxy to a constructor as its options (`NumberFormat`, `PluralRules`, `DateTimeFormat`, order of the reads).

## Implementation Plan

`src/ir/program/dynamic-object-constructors.ts`: `dynamicObjectConstruction` uses `answeringProxies.kindChain`, as its sibling
`toObjectOrThrow` does. `toObjectOf` already answers an object of any kind with itself.

## Acceptance criteria

- `Object(p) === p`, `new Object(p) === p`, also through a value, for a callable and a revoked proxy, and no trap runs.
- A program without a proxy keeps its bytes.
- No new branch: one arm for all objects.
