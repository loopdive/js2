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
- `evaluation.ts`: in a compiled program only what is certain decides (#9999). A function of the language is, where the
  code spells it by its own name (`isSpelled`), the name is not declared by the program, and its value
  is that function and nothing else. A store, a deletion or a changed prototype anywhere in the program adds to the value,
  and the condition is open again.
- Reuse: `isSpelled` and `onlyBuiltIn` move from `array-uses.ts` into `only-built-in.ts`, as they have users besides
  arrays now. `isSpelled` takes a path of any length, for `Object.prototype.__defineGetter__`. `declarationOf` moves from
  `known-types.ts` into the evaluation, which needs it too.

## Result (2026-12-27, on the branch of #10050)

Octane's Box2D, unchanged, gets layouts for 60 of 62 kinds of objects.

Acceptance:

1. `tests/issue-10051-functions-of-the-language.test.ts`: the replacement has no code in the module; for 24 programs that
   replace, delete or change one of the two, before the condition or by another function, the analysis keeps the branch.
2. The speed guard's programs keep their speed.
