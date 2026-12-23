---
id: 8453
title: "Prepared IR path: a class member reads a block binding named NaN or Infinity as the global constant"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: xs
feasibility: easy
task_type: bugfix
area: ir
language_feature: classes
goal: ir-full-coverage
sprint: current
parent: 7838
related: [8336]
---

# #8453 — a member reads a shadowed `NaN` as the global constant

## Problem

```js
var C;
{ let NaN = 2; C = class { x() { return NaN; } }; }
new C().x(); // Node: 2, Prepared path: NaN
```

The answer is wrong without a refusal. A method does this on main 23f541439f (measured 2026-12-22); since #8336 a field
initializer does it the same way. A function expression in the same block answers 2. Any other block binding read from
a member is refused by name ("is not in scope"), so only the identifiers that `from-ast.ts` folds to a constant before
it looks for a binding (`NaN`, `Infinity`) are affected.

## Implementation Plan

- The constant fold in `lowerIdentifier` (`src/ir/from-ast.ts`) asks whether the identifier resolves to a declaration
  of the program, the question the ordinary identifier path already asks, and leaves a shadowed one to that path. The
  member then refuses by name, or reads the binding once members of such a class are closures (#8421).

Acceptance: the example agrees with Node or is refused by name, for a method, an accessor, a constructor and a field
initializer. Code quality: the existing resolution question, no second shadowing test.
