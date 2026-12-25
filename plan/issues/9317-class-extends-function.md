---
id: 9317
title: "Prepared path: classes that extend Function, GeneratorFunction and the async siblings"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9230, 9264]
related: [8130, 8167, 8441, 9007]
---

# Classes that extend Function, GeneratorFunction and the async siblings

## Problem

`class F extends Function {}` and `new F("a", "return a * 2")` (9 ES2015 files under
`language/statements/class/subclass/builtin-objects/{Function,GeneratorFunction}`). Two causes, measured 2026-12-25 on
head 89417e3d1:

1. The class's `super(…)` makes a function of texts that the program passes to `new F`. The realm has no source for a
   text, so it stops there. A class that names `Function` was refused before it ran.
2. `F.prototype` inherits from `Function.prototype`, which is a function. The link of an ordinary object holds an
   ordinary object only.

## Implementation Plan

- `src/ir/eval/function-subclasses.ts` (new, beside `function-constructor-calls.ts`): the rewrite of known texts before
  the compile also serves the constructor of such a class. The texts are those that `new F(…)` passes, or those of the
  `super(…)` that ends its constructor. It compares the converted arguments with them and returns the function that they
  make, with the prototype of new.target. What makes the function is `functionOfHeld`, split from
  `functionConstructorCall`, so there is one path for all sites.
- `js.object.link-function-prototype`, a realm operation: marks an object as an heir of `Function.prototype`. The
  kernel's one answer for links that are functions (`entryLink`, #8130) knows the mark, so reads, `in`, `for in`,
  `instanceof` and `Object.getPrototypeOf` follow it without code of their own.
- `dynamic-class-heritage.ts` uses it where the heritage's `prototype` is `Function.prototype`. Any other function there
  stays the abort (PR 8991, issue 9007, is about those).

Quality criterion: no second comparison of texts with a function's making, and no walk over a prototype chain changed
beside `entryLink`.

## Result

- All 9 files pass.
- 366 related files (subclassing, `Function`, `GeneratorFunction`, functions), before and after: 345 to 354 pass, none lost.
- 805 programs of the byte-identity corpus keep their bytes.

## Limits

- Only constant texts. Another text stops the program at the `super(…)`, as `Function(text)` does.
- Not served, and stopped at the `super(…)`: a class without a name, one with fields or private methods, a constructor
  whose `super(…)` is not its last statement or that spells the name of its class, `new this("…")`, and a class in a
  module, beside a second script, or in a script that declares its own `Object`.
- A strict script whose text needs sloppy code is refused, as before (#7842).
- `Reflect.construct(F, [text], G)` reads `G.prototype` twice: once early, as in every derived class, and once here.
- `String(F)` of such a class stops ("own properties the realm does not all know"); `F.toString()` answers.
