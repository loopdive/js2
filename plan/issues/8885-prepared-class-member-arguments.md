---
id: 8885
title: "IR Prepared: a class method or accessor passes its arguments object on"
status: done
completed: 2026-12-24
created: 2026-12-23
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: arguments, class
goal: ir-full-coverage
sprint: current
related: [8229, 8151, 8464, 7844]
---

# #8885 — a class method or accessor passes its arguments object on

## Problem (measured)

Node's `lib/internal/per_context/primordials.js` (v24.24.0, line 642) was refused as a whole:

```js
class RegExpLikeForStringSplitting {
  #regex;
  constructor() { this.#regex = ReflectConstruct(RegExp, arguments); }
  exec() { return ReflectApply(OriginalRegExpPrototypeExec, this.#regex, arguments); }
}
// class RegExpLikeForStringSplitting has an `arguments` use, which the Prepared path does not define yet
```

A constructor's entry builds the object (#8229). A method's served `arguments.length` and `arguments[i]` only, and an
accessor's nothing.

## Implementation Plan

- `hasClassArgumentsFrame` (`src/ir/analysis/ast-scope.ts`) takes accessors, and `mappedArgumentNames` drops its
  exception for methods: every class member's entry can build an object that maps no parameter, as class code is strict.
- `declarationArgumentsFrame` (`src/ir/functions/arguments-object.ts`) asks that predicate where it asked for a
  constructor. A strict object's `callee` is an accessor that throws, so no function object is read.

Nothing new is built. Quality criterion: one predicate names the class members with a frame, no member kind has a rule
of its own.

## Acceptance

Methods (static, private, computed), getters and setters that hand `arguments` on agree with Node; other programs keep
their bytes.

## Result

- `tests/issue-8885-class-member-arguments.test.ts`: six programs agree with Node, each refused before.
- The 805 rows of `scripts/prepared-byte-identity.mts` are the same as main's (685d94bc61).
- Still refused: an arrow function that names its method's `arguments`, which would have to capture the object. The
  class refuses it by name; `arguments.length` alone in such an arrow stops the compile later, as before for methods and
  constructors.
- An independent review compared about 140 programs with Node (inheritance, call through a value, `call`/`apply`/`bind`,
  patterns, private and static members, frozen and redefined `arguments`): no wrong answer.
- The row of `tests/issue-7844-prepared-new-target.test.ts` that asserted the refusal of `m() { return arguments; }` is gone;
  the refusal that is left (the arrow function) has its row in the new test.
