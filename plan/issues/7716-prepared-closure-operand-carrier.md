---
id: 7716
title: "Prepared IR path: a closure operand of || / && or a dynamic var initializer takes its function value"
status: done
completed: 2026-12-03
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
related: [7684, 7710, 7354, 7349, 7718]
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
a dynamic module slot (`boxForDynamicModuleStorage`) already use it. These sites predate it. This slice takes the
`||` / `&&` join and the var initializer (`?:`: see below).

## Implementation Plan

- **Module:** `src/ir/from-ast.ts`. No new file, no new helper.
- **Reuse:** each of the two sites calls `functionObjects.storedCarrierValue(value, operand,
  functionObjectLoweringHost(cx))` in place of `boxConcreteToDynamic`, and keeps its own refusal for a value that is
  still not dynamic afterwards:
  1. `logicalOperandCarrier` (the `&&` / `||` mixed join);
  2. the `widenDynamic` initializer box in `lowerVariableDeclaration`. The `dynamicHomeClosure` branch above it stays:
     it calls `functionObjectDynamicValue` on every lane, which `storedCarrierValue` does not off the function-object
     lane, so folding it could change ordinary-pipeline bytes.
- **`?:` dropped (2026-12-03):** the conditional arm join (`armOnCarrier`) belongs to lane L7701 (#7686/#7725 stack),
  so this slice leaves it alone. `g ? g : function () {…}` still refuses there ("conditional arm has no carrier").
- **Duplicate removed:** two hand-rolled "box onto the carrier" choices become the one shared rule, so a future
  carrier kind is added in one place. Review (2026-12-03) found that the "box, then check dynamic" test was also
  written out in `dynamicStoreOperand` and in `carrierOperand` (in `dynamic-comparison-lowering.ts`). `carrierOperand`
  now lives next to `storedCarrierValue` in `function-object-lowering.ts`. Both new sites, `dynamicStoreOperand`, the
  comparison and `+` paths, and `switch-dispatch.ts` all use it.
- **Out of scope:** the other `boxConcreteToDynamic` call sites (call arguments, assignments, …). Filed as #7718.
- **Byte identity:** off the function-object lane, `storedCarrierValue` is `boxConcrete` = `boxConcreteToDynamic`, so
  ordinary pipeline and gc bytes cannot change. On the Prepared lane, only operands that refused before change: a
  closure, or (via `concreteIntoDynamic`) a raw externref. Expect `check:prepared-bytes` to be identical (its corpus
  compiles only successful programs).

**Code-quality acceptance:** no new helper or duplicate predicate. Each of the two sites is one call to the shared
rule plus its existing refusal. Net LOC in `src/` falls (measured: −11).

## Acceptance

- The acorn-shaped repro compiles once #7710's `Object.hasOwn` is on main (checked with both branches combined). The
  test uses an object member in place of `Object.hasOwn` so it runs on main alone. The `&&` row, a closure on the left
  of `||` and the dynamic-var row also compile with zero abort bodies and agree with node:
  `tests/issue-7716-closure-operand-carrier.test.ts` (`agreesWithNode`).
- Tests cover:
  - `||` with the fallback taken and not taken;
  - `&&`;
  - the dynamic `var` initializer;
  - calling the result;
  - `typeof` the result.
- `check:prepared-bytes` identical to base. gc / ordinary bytes unchanged (`byte-diff-corpus --corpus sample`).
