---
id: 10051
title: "A function of the language that nothing replaces is there"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9067, 9999, 10049, 10050]
---

# #10051 — A function of the language that nothing replaces is there

## Problem

Old programs bring what an engine lacked:

```js
if (!(Object.defineProperty instanceof Function) && Object.prototype.__defineGetter__ instanceof Function)
  Object.defineProperty = function (object, name, accessors) { /* … */ };
```

js2 has `Object.defineProperty`, so this never runs. The object flow did not know it and counted the function in, with
objects that get properties under any name. In Octane's Box2D this is one of four causes that leave all 62 kinds of
objects without a fixed layout.

## Implementation Plan

- `conditions.ts` (#9067) decides conditions by the values of their operands. New there: `instanceof` with the language's
  own `Function` is true for a function of the language that still inherits from `Function.prototype`. Never false.
- `evaluation.ts`: in a compiled program only what is certain decides (#9999). An object or a function of the language
  is, where the code spells it (`spelledBuiltIn`), no scope of the program declares the name, and the value is that object
  and nothing else. So `if (!Object.assign)` and `typeof Object.assign === "function"` are decided too. A store, a
  deletion or a changed prototype anywhere in the program adds to the value, and the condition is open again.
- An object of the language can also be reached by a key that the program does not spell. If such a key was read off
  `Object`, nothing below it decides (`isFoundUnspelled`). From an ordinary object only `constructor` leads there: an
  unspelled key can now be `constructor` where the program has that word as a text, as it can be `__proto__` (#9943).
- Reuse: `isSpelled` and `onlyBuiltIn` move from `array-uses.ts` into `only-built-in.ts`, as they have users besides
  arrays now, and `isSpelled` becomes `spelledBuiltIn`, for paths of any length.

Known limit: a program that builds the word "constructor" from pieces, or lists the names of a prototype, and then uses it
to replace a function of the language whose absence it also tests, ends at that test.

## Result (2026-12-27, on the branch of #10050)

Octane's Box2D, unchanged, gets layouts for 60 of 62 kinds of objects.

A review with fresh context found two faults in the first version: a function in a block that has the name of a built-in,
and `constructor` as an unspelled key. Both are fixed and in the tests.

Acceptance:

1. `tests/issue-10051-functions-of-the-language.test.ts`: the replacement has no code in the module; for 34 programs that
   replace, delete or change one of the two, before the condition or by another function, the analysis keeps the branch.
2. The speed guard's programs keep their speed.
