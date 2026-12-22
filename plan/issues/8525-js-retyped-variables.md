---
id: 8525
title: "A JavaScript variable that holds several types is a type error, or reads back NaN (GitHub issue 7077)"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: checker
goal: compilable
related: [7337, 8391, 8524]
---

# A JavaScript variable that holds several types

External report: https://github.com/loopdive/js2/issues/7077.

## Problem

Measured on main bb1f46a320 (2026-12-22):

- `var x = 1; x = "one";` in a `.js` file is a compile error (TS2322) unless
  `skipSemanticDiagnostics` is on. Acorn 8.16.0 has five such errors.
- With the option on, the variable's own slot is right (#7337), but every type
  that flows from it is still the checker's `number`: `typeof f()` says
  `"number"`, and an array element, a property, a result, a generator's value or
  a Promise's value reads back `NaN`.

## Implementation Plan

The cause is one wrong fact: the checker takes the variable's type from its
initializer, and the program never stated it. So the fact is corrected once,
where it arises, instead of at each reader.

- `src/checker/js-retyped-variables.ts` finds the variables of the JavaScript
  files that hold primitives of several types, declares the union of what they
  hold (`number | string`), and has a new program check the same parsed files.
  It repeats while a store adds a type: in `z = y`, `z` holds what `y` turned
  out to hold.
- It then looks at every read. Where the checker does not know one type, the
  declaration is withdrawn, and the variable is what it was on main: a type
  error, or without type errors the initializer's type. So codegen never meets
  the union, whose operations it knows less well than each type's.
- It does not start where the checker cannot know: a store in another function,
  a file with `eval` or `with`, an exported variable, a variable that also holds
  an object, a bigint or a symbol.
- It reuses `identifierWritesOf` for what a store is and `identifierWriteFact`
  for what it stores. Codegen does not change.
- A JSDoc type is the author's statement and stays checked. So do properties,
  elements and arguments, and every TypeScript file.
- All five analyzers go through it: single source, multi source, files on disk,
  and the two incremental services. An incremental service parses a changed file
  anew for the next program, because its types follow from every file.

This replaces #8524, which taught a dozen files of the frozen emitter about
retyped results. Two earlier versions of this change were given up after review:
`any` took the methods of the initializer's type from reads before the store,
and an unrestricted union sent working programs to the emitter's union paths.

### Acceptance criteria

- `var x = 1; x = "one"; console.log(x)` compiles without a flag, and
  `typeof f()` is right for `function f() { let y = 1; y = "one"; return y; }`.
- A read of a declared variable has the type a value of that type has written in
  its place.
- Programs without such a variable compile to identical bytes.
- One place decides which variables are retyped; no reader has a special case.

## Not covered

These stay as on main: a type error, or, without type errors, the initializer's
type.

- A read that may see either type: `if (c) y = "a"; return y;`.
- A variable that a function reads or stores and that is declared outside it.
- `x += "a"` for a number `x`, and `s++` for a string `s`, before another read:
  the checker keeps the type from before.
- `let y = 1; y = id("a")`, where the checker knows nothing about the value.
- Retyped properties, elements and default parameters, and `null` in a variable
  that holds an object.

What fails for the value itself on main now also fails through a retyped
variable that main rejected: `[3, true]` holds `1` for `true`, `[undefined, 2]`
loses its `undefined`, `h("one")` for `function h(p = 2)` answers `NaN`,
`new Map([["b", 1]]).get("b")` prints nothing. Two fail only for the variable:
`const [c] = x` answers `null` and `f(...x)` passes nothing for a retyped string.
