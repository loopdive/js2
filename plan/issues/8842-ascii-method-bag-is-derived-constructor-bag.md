---
id: 8842
title: "An ASCII method gets its identity string as its prototype once the program has a derived constructor"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [8167, 8327, 8841]
---

# #8842 — two bags with one structure

## Problem

Found in the review of #8841, wrong on main bbe6471391 and before PR 8394 (d2a5c5e1e5). Append this to the `scanner`
source of `tests/helpers/prepared-ascii-scanner.ts` and compile it as one `.mjs` file on the Prepared path (standalone, WasmGC):

```js
class A { static s() { return "As"; } }
class B extends A { constructor() { super(); this.w = 2; } }
Object.getPrototypeOf(methods.unit) === Function.prototype; // false, Node: true
typeof methods.unit.call; // traps (unreachable), Node: "function"
```

`methods.unit.apply`, `.hasOwnProperty`, a missing property, `"call" in methods.unit` and calls through `.call` trap as well.

## Cause

`ORDINARY_SLOT_SUBTYPES` (`src/backend/wasmgc/program/native-realm.ts`) gives `$AsciiMethodBag` and
`$DerivedConstructorBag` the same slot, an immutable `externref`, so to a cast they are one type. The prototype lookup in
`src/runtime/wasmgc/values/builtin-function-prototype-bodies.ts` asks whether the bag is a derived constructor's, gets yes
for the method, and takes the identity string for its prototype (read from the code, not traced). The BigInt wrapper has the
same structure. `internalGcCarriers` does not notice: it looks only for types that become equal through it.

## Implementation Plan

- Give the two bags structures of their own that also differ after externref has become anyref. The mutable `externref` slot
  is taken by the source text's bag (#8841), so one of them needs a slot of another kind.
- Check the BigInt wrapper against both.
- Test: the program above, and one that reserves all subtypes of the ordinary carrier and wants different structures for
  each pair, before and after the projection.
