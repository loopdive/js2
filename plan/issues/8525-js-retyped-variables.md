---
id: 8525
title: "A JavaScript variable that holds several types is a type error (GitHub issue 7077)"
status: done
completed: 2026-12-23
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: checker
goal: compilable
related: [7337, 8391, 8524]
# 2026-12-23: the import and the call of the new module; both belong at the type gate.
loc-budget-allow:
  - src/compiler.ts
---

# A JavaScript variable that holds several types

External report: https://github.com/loopdive/js2/issues/7077.

## Problem

`var x = 1; x = "one";` in a `.js` file is a compile error (TS2322) unless
`skipSemanticDiagnostics` is on (measured on main bb1f46a320, 2026-12-22). The
checker takes the variable's type from its initializer; the program never stated
one.

## Implementation Plan

A rejected JavaScript file is compiled with each such variable split into one
variable per type: `var x = 1, x$string; x$string = "one";`. A program that
compiles today never comes there, so none can change.

- `src/compiler.ts` asks `withSplitVariables` when its type gate rejects a single
  source, and takes the answer only if the split file passes all its gates.
- `src/checker/js-retyped-variables.ts` decides. It declares the union of what a
  variable holds (`number | string`) in a copy of the file, and repeats while a
  store adds a type: in `z = y`, `z` holds what `y` turned out to hold. Then it
  asks the checker for the one type at each read and store. If one is not certain,
  that variable is not split, and its store is the type error it was.
- A read then finds the last store, if the checker knows every store that may be
  the last: that store had the read's type, so it went to the same variable.
  Codegen meets ordinary variables only.
- Only stores whose order is plain are allowed: a statement of its own (also
  `a = b = 1` and `a = 1, b = 2`), a declaration, or the head of a loop. One amid an
  expression, as in `f(x = 1)` or `case (x = 1)`, leaves the variable whole.
- So does a store that the checker does not see or loses: in another function, in a
  `finally`, in a `try` inside another (the outer `catch` misses it), in a
  `var x` inside `catch (x)` (which stores into the parameter), through the
  global object, in a file with `eval`, `Function` or `with`, or of an exported
  variable. And so does a read inside a destructuring pattern.
- The checker takes a named or generator function that is called at once for code
  that runs there and only there, so a function may read a split variable only after
  its last store. It takes a `switch` whose cases cover the operand's type for
  complete, so the copy it is asked about has an empty `default` in every `switch`.
- An added variable is declared with its type only if every store proves it by its
  syntax (`"a"`, `+b`, `typeof c`). Codegen trusts a declared type, but the checker
  is wrong for `a[5]`, which may be `undefined`. The others have no type, as
  `let x2;` has none. (One that holds only `undefined` is `any`: without a type,
  codegen gives it a number's slot.)
- A missing type hides the error of another store that takes the value: `x = undefined; z = x`
  for a number `z`. So two splits must pass the gates: one with every type declared,
  and the one that is compiled.
- `src/checker/js-variable-split.ts` edits the parsed tree, not the text, so that
  positions, source maps and `Function.prototype.toString` stay.
- It reuses `identifierWritesOf` for what a store is, `identifierWriteFact` for
  what it stores, and `intrinsic-prototype-writes.ts` for the unseen stores.

Earlier versions gave the one variable a wider type (`any`, then the union, then
the union in rejected files only) and were given up after review: codegen has
many readers that take the slot for the type at the read, and each version left
some of them wrong. With a variable per type there is no such slot.

### Acceptance criteria

- `var x = 1; x = "one"; console.log(x)` compiles without a flag, and
  `typeof f()` is right for `function f() { let y = 1; y = "one"; return y; }`.
- A program that compiles without this change compiles to identical bytes.
- An accepted program does what it does on main with an ordinary variable of the
  type in the place of the retyped one.
- One place decides which variables are split; no reader has a special case.

## Not covered

Still a type error, with the errors of main (a program that passes the type gate
and then fails in codegen has codegen's error, as its hand-split form has):

- A read that may see either type: `if (c) y = "a"; return y;`.
- A variable that one function declares and another stores, or reads before the
  last store.
- `x += "a"` for a number `x`.
- A store amid an expression, or in a `try` inside another.
- `var { x } = o` for a retyped `x`.
- `let y = 1; y = id("a")`, where the checker knows nothing about the value.
- `({ x = 1 } = o)` for a retyped `x`.
- Retyped properties, elements and default parameters, a variable that also holds
  an object, a bigint or a symbol, a JSDoc type, and every TypeScript file.

Unchanged where type errors do not reject a program (`skipSemanticDiagnostics`,
several files): the variable's own value is right there (#7337), but what flows
from it keeps the initializer's type. #8524 covers results and `typeof` there.

An accepted program can meet a defect that ordinary variables and values have on
main: `[3, true]` holds `1` for `true`, `new Set("ab").size` is `0`, `h("one")` for
`function h(p = 2)` answers `NaN`, `new Map([["b", 1]]).get("b")` is wrong, a boolean from an
untyped source (`x = a[0]`) fails validation for `x == 1` and `x.toString()`, and for
`let v = "q"; v = "xy";` so are `f(...v)`, `const { [0]: c } = v` and `o[v] += 2`.
