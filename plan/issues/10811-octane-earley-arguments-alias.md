---
id: 10811
title: "Octane's EarleyBoyer: a variable that names the arguments needs no arguments object"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
sprint: current
related: [7562, 7717, 8151, 9569, 10112]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 104
  reason: "2027-01-01: whether a variable is only another name of the arguments object is a new question to the AST, in a module of its own (84 lines)"
---

# Octane's EarleyBoyer: a variable that names the arguments needs no arguments object

## Problem

EarleyBoyer takes about twice as long as in V8 (2026-12-31, main fa140b988e). Its lists are made by

```js
function sc_list() {
  var res = null;
  var a = arguments;
  for (var i = a.length - 1; i >= 0; i--) res = new sc_Pair(a[i], res);
  return res;
}
```

The entry frame (#7562, #7717) serves `arguments.length` and `arguments[i]` without an object. `var a = arguments` counted as
an escape, so each call made an arguments object with descriptors, and each read was a property lookup. By hand, lists
without the object took 9.3 ±1.7 % off the run.

Two more things showed up there:

- A missing position (`arguments[7]` of two) asks `Object.prototype` at run time, also in programs that cannot add an element to
  a prototype. That question also trapped `object == number` in every program that reads `arguments[0]`.
- Parameters that the code first tests with `instanceof` were guessed to be numbers (#9569), for a comparison behind that test.

## Implementation Plan

- `analysis/arguments-alias.ts` (new): `argumentsAliasOf(fn)`, the variable that the top of a function body gives `arguments`, if
  the code only reads `length` and elements with a number as key through it, in the function itself, after the declaration,
  and nothing else binds or writes the name. The two predicates on such reads move there from `ast-scope.ts`.
- `analysis/ast-scope.ts`: `argumentsUsePlan` asks for an alias where the object would be needed otherwise, and plans its uses by
  the same walk. `argumentsObjectOwner` answers for the alias, so the readers of elements and lengths need no second arm.
- `from-ast.ts`: the declaration of an alias needs no code.
- `functions/arguments-element-read.ts`: a missing position is `undefined` at once where `prototypesArePristine` proves that no
  prototype has elements (`numberVectors.mayInheritElements`, the same answer that arrays use).
- `analysis/parameter-guesses.ts`: a guess needs more weight than the class tests on the same parameter.
- Quality: one walk over the uses, one frame, no copy of an element or length arm.
- Acceptance: EarleyBoyer gets faster, no other Octane program slower; every other use of the variable keeps the object.
