---
id: 8659
title: "Prepared IR path: symbol.description answers undefined where the program holds Object.prototype alone"
status: done
assignee: ttraenkler/session-g
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7934, 7574, 7732, 8644]
---

# #8659 — `symbol.description` answers `undefined`

## Problem

A silent wrong answer on main (`85432353`), found by the review of #8644:

```js
var o = {}, s = Symbol("q");
o[s] = 1;
Object.keys({});
o[s];
s.description; // "q" in node, undefined on the Prepared path
```

A constant member read of a value of three or more kinds, one of them an object, uses one shared `js.object.get`: each
kind only chooses the object the lookup starts on. A Symbol starts on `Symbol.prototype` where the program holds it,
else on `Object.prototype`. `description` is on neither then: `primitiveRead` answers it without a prototype (#7934),
and the shared lookup skipped that.

How far it reached: a constant read of `description` off a value of three or more possible kinds, in a program that
holds `Object.prototype` and never names `Symbol.prototype`. A program holds `Object.prototype` where it names it, uses
`Object` as a value, or reads a computed key as above; a static call alone does not. The value was `undefined` without
an abort, so a program just went on with it.

The review found a second cause of wrong answers: the prototype of `Symbol` and `BigInt` counted as reached only by
the read `Symbol.prototype`. A program that got it by destructuring, a computed key, `Reflect.get`, a property
descriptor or a function `f => f.prototype` and changed it still read the unchanged one.

## Implementation Plan

- `dynamic-member-reads.ts`: `readsWithoutPrototype(b, kind, name)`, what `primitiveRead` answers itself because the
  wrapper prototype is not held.
- `dynamic-member-access.ts`: the shared lookup is used only where no kind reads that way. The refusal rule beside it
  wrote the same test out; it uses the predicate too, and so does `primitiveRead` itself.
- `source-plain-objects.ts`: the prototype of `Symbol` and `BigInt` is held where the constructor is read as a value,
  by the rule the wrapper constructors already have (`wrapperUse`).

### Acceptance criteria

- The program above agrees with node, also through a function whose argument can be a Symbol, an object or a primitive.
- A `Symbol.prototype` or `BigInt.prototype` changed without its name in the source is read as changed.
- No test262 file of `built-ins/Symbol` is lost.
- Code quality: one predicate, no second copy of the test.

## Result (2026-12-23)

- The program above agrees with node, also through a function whose argument can be a Symbol, an object or a primitive.
- 103 test262 files of `Symbol` and `.description`, `TEST262_COMPILER_PATH=ir`, standalone, both runs with the same
  runner: 64 pass on main `85432353`, 64 with this change, no file changes its verdict. test262 has no file that shows
  the wrong answer.
- After the review's fix (the prototype held where the constructor is a value), on main `ce774dd1`: 242 test262 files of
  `Symbol`, `BigInt`, `typeof` and their users; 122 pass, and none of the other 120 passes on main.
