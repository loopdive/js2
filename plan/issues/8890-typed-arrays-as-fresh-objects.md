---
id: 8890
title: "IR: a write to an element of a typed array takes the direct call away from every Math method"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: math
es_edition: multi
goal: performance
related: [7350, 7628, 8832, 8886]
assignee: "ttraenkler/claude-linear-speed"
origin: "Project lead, 2026-12-23: bring js2 on linear memory to V8's speed on the six js2 programs of the wasm.fyi benchmark"
---

# #8890 — `t[i] = v` on a typed array takes the direct call away from `Math.min`

## Problem

```js
const out = new Uint8Array(64);
function fill(n) { for (let i = 0; i < n; i++) out[i] = Math.min(i, 9); }
```

`Math.min` stays a direct call only where no write in the program may store `min` on `Math`. `out[i] = …` names no key, so
it counts as a write of every key unless its receiver is known to be the program's own object. An object literal, an array
literal and an `Object.create(…)` result were known to be that. `new Uint8Array(64)` was not, so a program that fills a
typed array looked up every `Math` method on the realm at every call. In `lz77-codec` that is the match loop.

A read by key has the same problem: `head[prev[i]]` may name `defineProperty`, unless what `prev` holds is known.

## Implementation Plan

| Step | Where |
|---|---|
| `new Array(…)` and `new` of a typed array answer a fresh object, while the constructor is the built-in | `realm/realm-member-writes.ts`: `Freshness` is now the list of built-ins it rests on, which replaces the special case for `Object.create` |
| an element of a name that only ever holds typed arrays is a number, or `undefined` | `objects/key-values.ts`: `keyValues` takes a `NameKnowledge` (the values of a name, and whether it holds typed arrays) |

The constructor is the built-in where the program binds no such name and no write that may reach a realm object names it.
That is asked in the fixpoint that already drops the names a write may rebind.

**Acceptance:** `Math.floor` folds in the programs of the first table in the test and in none of the second.

## Limit

The value that a `var` holds before its initializer runs is left out, as everywhere in `key-values.ts`. The texts it can
have name no key writer. An element read by such a key can be anything the program stored as the property `undefined` of
the typed array. So a program that puts together a key writer's name at run time, stores it there and reads it back
through a `var` it has not initialized yet replaces a `Math` method unseen.

## Result

`lz77-codec` on linear memory against V8 for the same source (2026-12-24, Node 22.24.0, a shared 4-core cloud machine):
4.0x to 1.8x, measured on top of #8891. The other five programs of the benchmark do not change.

## Tests

`tests/issue-8832-math-write-of-another-key.test.ts`: 6 programs that keep `Math.floor` direct, 10 that must not, and one
that agrees with Node.
