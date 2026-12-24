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
| what `new Array(…)` and `new` of a typed array answer is a fresh object while the constructor is the built-in | `realm/realm-member-writes.ts`: each fresh value has a `Maker`, which replaces the special case for `Object.create` |
| an element of a name that only ever holds typed arrays is a number, or `undefined`, which is no index | `objects/key-values.ts`: `keyValues` takes a `NameKnowledge` (the values of a name, and whether it holds typed arrays) |
| in such a program only a Math call that the direct form never refuses becomes direct | `realm/builtin-global-binding.ts`: the rule of #8832 for a program that writes another member of `Math` |

The constructor is the built-in where the program binds no such name and no write that may reach a realm object names it.
That is asked in the fixpoint that already drops the names a write may rebind.

The last row keeps what compiles today: `Math.hypot(…)`, `Math.hasOwnProperty(…)` or `Object.defineProperty(o, ...x)` have
no direct form, and the front end refuses them where they would become direct. The realm runs them.

**Acceptance:** `Math.floor` folds in the programs of the first table in the test and in none of the second.

## Limit

- The value that a `var` holds before its initializer runs is left out, as everywhere in `key-values.ts`. The texts it can
  have name no key writer. An element read by such a key can be anything the program stored as the property `undefined` of
  the typed array. So a program that puts together a key writer's name at run time, stores it there and reads it back
  through a `var` it has not initialized yet replaces a `Math` method unseen.
- The same goes for a BigInt key of more than 15 digits: it is no index, and the evaluator does not tell a BigInt from a
  number. The realm stops at such a key of a typed array at run time.

## Result

`lz77-codec` on linear memory against V8 for the same source, on top of #8891 (2026-12-24, Node 22.24.0, a shared 4-core
cloud machine that is busy with other work, three runs one after the other):

| | Before | After |
|---|---|---|
| time against V8 | 3.0x, 3.8x, 5.1x | 2.1x, 2.5x, 4.0x |
| module, `wasm-opt -O4` | 119,019 bytes | 31,182 bytes |

The other five programs of the benchmark do not change.

## Tests

`tests/issue-8832-math-write-of-another-key.test.ts`: 6 programs that keep `Math.floor` direct, 12 that must not, and 6
that agree with Node.

## Review (2026-12-24)

An agent with fresh context reviewed the first version.

| Finding | Outcome |
|---|---|
| Programs with `Math.hypot`, `Math.sinh`, `Math.hasOwnProperty` or a spread into `Object.defineProperty` next to a write to a typed array no longer compiled, or stopped at run time | Fixed: the third step of the plan; five programs in the test |
| An element past the end is `undefined`, but its use as a key counted as an index | Fixed: `MAY_BE_MISSING` |
| BigInt keys of more than 15 digits | Named under "Limit" |
| Stale comments, a second walk over the bindings, one set for two kinds of names, a hand-written list of typed arrays | Fixed |
| No test for a constructor that is replaced in a later round of the fixpoint | Added |
