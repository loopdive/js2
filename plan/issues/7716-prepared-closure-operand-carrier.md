---
id: 7716
title: "Prepared IR path: a closure operand of ||, &&, ?: or a dynamic var initializer takes its function value"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [7684, 7710, 7354, 7349]
---

# #7716 — A closure operand on the carrier takes its function value

## Problem (measured)

Acorn (umbrella #7684) opens with
`var hasOwn = Object.hasOwn || (function (obj, propName) { … })`. On main `0a1a47fd` (2026-12-03), the Prepared entry
(`wholeProgram: { kind: "prepared-program-required" }`, standalone, `allowJs`) refuses this whole program:

```js
var hasOwn = Object.hasOwn || (function (obj, p) { return Object.prototype.hasOwnProperty.call(obj, p); });
if (!hasOwn({ a: 1 }, "a")) throw new Error("bad");
```

`logical-value-unsupported: operator '||' right operand of closure(dynamic,dynamic)->dynamic has no dynamic carrier`.
The integration lane confirms acorn stops here. The same gap appears at two sibling sites, also measured on main
`0a1a47fd`:

| Source | Refusal |
| --- | --- |
| `a && function () {…}` | `logical-value-unsupported … '&&' right operand of closure … has no dynamic carrier` |
| `g ? g : function () {…}` | `operand-coercion-unsupported: conditional arm has no carrier` |
| `var f = null \|\| function () {…}` (the `\|\|` folds; the var is a proven dynamic binding) | `proven dynamic binding 'f' initializer has no supported carrier` |

Cause: each site puts a concrete value on the carrier through `boxConcreteToDynamic` (`src/ir/from-ast.ts`), which boxes
strings, numbers, Booleans and Prepared object literals but not a closure. The shared rule for "a value stored into a
dynamic carrier" already exists and covers closures: `storedCarrierValue` (`src/ir/function-object-lowering.ts`). Where
closures are function objects (`createsFunctionObjects`), it takes a closure's function value
(`functionObjectDynamicValue`); elsewhere it is `boxConcrete`, which is `boxConcreteToDynamic` itself. Assignments into
a dynamic module slot (`boxForDynamicModuleStorage`) already use it. These three sites predate it.

## Implementation Plan

- **Module:** `src/ir/from-ast.ts`. No new file, no new helper.
- **Reuse:** each of the three sites calls `functionObjects.storedCarrierValue(value, operand,
  functionObjectLoweringHost(cx))` in place of `boxConcreteToDynamic`, and keeps its own refusal for a value that is
  still not dynamic afterwards:
  1. `logicalOperandCarrier` (the `&&` / `||` mixed join);
  2. the conditional's `armOnCarrier` box (`lowerConditional…`, the joined-on-carrier arms);
  3. the `widenDynamic` initializer box in the variable-declaration lowering. The `dynamicHomeClosure` branch above it
     becomes the same call if that subsumes it without changing bytes; otherwise it stays.
- **Duplicate removed:** three hand-rolled "box onto the carrier" choices become the one shared rule, so a future
  carrier kind is added in one place.
- **Out of scope:** any other `boxConcreteToDynamic` call site (call arguments, binary operands, …). Those are listed in
  the PR as candidates, with no change.
- **Byte identity:** off the function-object lane, `storedCarrierValue` is `boxConcrete` = `boxConcreteToDynamic`, so
  ordinary pipeline and gc bytes cannot change. On the Prepared lane, only operands that refused before change: a
  closure, or (via `concreteIntoDynamic`) a raw externref. Expect `check:prepared-bytes` to be identical (its corpus
  compiles only successful programs).

**Code-quality acceptance:** no new helper or duplicate predicate. Each of the three sites is one call to the shared
rule plus its existing refusal. Net LOC in `src/` is about zero (an estimate).

## Acceptance

- The acorn-shaped repro and the three table rows compile with zero abort bodies and agree with node:
  `tests/issue-7716-closure-operand-carrier.test.ts` (`agreesWithNode`).
- Tests cover:
  - `||` with the fallback taken and not taken;
  - `&&`;
  - `?:` with each arm a closure;
  - the dynamic `var` initializer;
  - calling the result;
  - `typeof` the result.
- `check:prepared-bytes` identical to base. gc / ordinary bytes unchanged (`byte-diff-corpus --corpus sample`).
