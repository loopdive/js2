---
id: 8511
title: "Prepared IR path: a built-in called in a loop beside a computed read traps without a name"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: built-in-functions
goal: ir-full-coverage
sprint: current
related: [7354, 8482]
---

# #8511 — a built-in called in a loop beside a computed read traps without a name

## Problem (measured)

```js
var g = function (v) { return v; };
g(1);
var a = ["p", "q"], o = { p: 1, q: 2 };
for (var i = 0; i < 2; i++) { Math.floor(i); o[a[i]]; }
```

The program ends in a bare `unreachable` in `__call_fn_method_1`, with no abort site. Node runs it. `Math.abs` does the
same. Seen on main b8631823f1 and 1fa8225669, 2026-12-22, standalone, `prepared-program-required`.

- Without the call through a function value (`g(1)`), the same program is refused by name:
  `js.closure.call:1 in a program that creates no function value has no Prepared intrinsic`.
- It runs with the computed read replaced by a store, with number keys, without the loop, or with the user's own
  `floor` function. A read of `Math.floor` itself is right; only its call fails.
- String concatenation is not needed.

## Cause (partly known)

In such a loop the call is lowered to the dispatcher `js.closure.call:N`, which serves source functions; for a built-in
callee it ends in `unreachable`. Elsewhere `dynamicPrototypeMethodCall` (`src/ir/program/dynamic-prototype-methods.ts`)
or a step before it binds the call to the built-in. Not checked yet: why it does not here. A getter behind the computed
read could replace `Math.floor`, and the loop makes that read come before the next call, which would fit all cases above.

## Two parts

1. A dispatcher that meets a built-in it does not serve aborts by name, as every other gap does.
2. The call works: the dispatcher serves the realm's built-ins, or the call keeps a guarded direct form.

## Acceptance

The program above and its variants give Node's answer, also where a getter does replace `Math.floor` in the loop; no
bare `unreachable` remains in the dispatcher.
