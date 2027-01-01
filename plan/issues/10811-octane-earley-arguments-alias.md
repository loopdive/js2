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
  count: 83
  reason: "2027-01-01: whether a variable is only another name of the arguments object is a new question to the AST, in a module of its own"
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

Parameters that the code first tests with `instanceof` were also guessed to be numbers (#9569), for a comparison behind that
test.

## Implementation Plan

- `analysis/arguments-alias.ts` (new): `argumentsAliasOf(fn)`, the variable that the top of a function body gives `arguments`, if
  the code only reads `length` and supplied elements through it: with the counter of a `for` loop that stays between 0 and the
  length. So no read asks a prototype. Nested code, classes, other bindings and writes of the name keep the object, and so do
  functions with parameters, which sloppy code shares with the object. The two predicates on such reads move there from
  `ast-scope.ts`.
- `shared/numeric-loop-index.ts`: `loopCounterOf`, taken out of `isNumericLoopIndex`, which now asks it.
- `analysis/ast-scope.ts`: `argumentsUsePlan` asks for an alias where the object would be needed otherwise, and plans its uses by
  the same walk. `argumentsObjectOwner` answers for the alias, so the readers of elements and lengths need no second arm.
- `functions/arguments-element-read.ts`: a read that such a counter proves supplied has no arm for a missing position, also for the
  name `arguments`. That arm asks `Object.prototype`, and trapped a later conversion of an object to a text or number.
- `from-ast.ts`: the declaration of an alias needs no code.
- `analysis/parameter-guesses.ts`: a guess needs more weight than the class tests on the same parameter.
- Quality: one walk over the uses, one frame, no copy of an element or length arm.
- Acceptance: EarleyBoyer gets faster, no other Octane program slower; every other use of the variable keeps the object.

## Result

30 processes of each, interleaved, 2027-01-01 against main fa140b988e: EarleyBoyer 5.6 ±1.5 % faster, its module 340,316 to
338,006 bytes. Richards, DeltaBlue, Crypto, RayTrace, Splay, NavierStokes and Box2D: the
same bytes.

Loops over `arguments[i]` that turn a list or an object into a text trapped on main, and now answer as node does.

Tried without gain: answering a missing position without asking the prototype where none can have elements (same module).

A first version took every key that is a number, and functions with parameters. The review found five kinds of program that ran
before and then trapped: elements on a prototype, a parameter that another binding hides, class fields, and two holes in
the proof of numbers. The rule above leaves no room for them, and the tests hold them.
