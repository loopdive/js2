---
id: 9700
title: "Programs that replace a built-in get the types of the built-in"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [9445]
related: [9652, 9675, 8869]
---

# Programs that replace a built-in get the types of the built-in

## Problem

The object flow trusts what a built-in gives although the file has replaced it. Every use of the result as a number or an
array is then compiled for the wrong kind and answers `NaN` or traps:

```js
Array.prototype[Symbol.iterator] = function* () { yield "own"; };
function first(list) { for (const x of list) return x; } // taken for a number
globalThis.Math = { floor() { return "own"; } }; // Math.floor(3.5) is still taken for a number
```

Found by the review of #9675 (5fb6160902, 2026-12-26). One file was wrong before; #9675 brings it to several modules.

## Implementation Plan

- `outside.ts` records stores into the global object by any route in one place, `changed`: by name, as a property, by a
  computed name, by `defineProperty`. The set in `names.ts` goes away.
- An open value says with `From.global` that it may be the global object, so a store into such a value counts too.
- `built-ins.ts` answers whether iterating runs code of the file (`iteratesOtherwise`): a method under a symbol in the
  chain of the iterable, or `next`, `return` or `throw` stored above the iterators of the language. `iterate` and
  `iterator` add an open value then.

Acceptance: the programs of `tests/issue-9700-replaced-built-ins.test.ts` answer as Node does on both targets; a program
that leaves the built-ins alone keeps its types and its bytes; no second record of global stores.

## Limit

A store into the global object through a parameter or a computed name traps at run time (`unmodelled:%GlobalObject%`), so
the test only asks the analysis about those two.
