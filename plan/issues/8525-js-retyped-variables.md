---
id: 8525
title: "A JavaScript variable that holds several types is a type error (GitHub issue 7077)"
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
# 2026-12-22: one line, the import of the new module; its call replaces a line.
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

A rejected JavaScript file is checked once more, with the types of such variables
declared. A program that compiles today never comes there, so none can change.

- `src/compiler.ts` asks `withRetypedVariables` right after the analysis of a
  single source, with its own type gate as the question "is it rejected?".
- `src/checker/js-retyped-variables.ts` parses the file anew, finds the variables
  that hold primitives of several types, and declares the union of what they hold
  (`number | string`). It repeats while a store adds a type: in `z = y`, `z`
  holds what `y` turned out to hold.
- It then looks at every read. Where the checker does not know one certain type,
  the declaration is withdrawn, and the store is the type error it was. If any
  type error is left, the first analysis and its errors stand.
- It does not start where the checker loses track of a store: in another
  function, in a `finally`, inside a destructuring pattern, through the global
  object, in a file with `eval`, `Function` or `with`, or for an exported variable.
- It reuses `identifierWritesOf` for what a store is, `identifierWriteFact` for
  what it stores, and `intrinsic-prototype-writes.ts` for the unseen stores.
  Codegen does not change.

Three earlier versions were given up after review: `any` as the type, a union
without conditions, and a union declared in every JavaScript program. Each made
some program worse that compiled before: main is sometimes right because it does
not know a type (`new Set("ab").size` is `0`, `new Set(x).size` of a retyped `x`
is `2`).

### Acceptance criteria

- `var x = 1; x = "one"; console.log(x)` compiles without a flag, and
  `typeof f()` is right for `function f() { let y = 1; y = "one"; return y; }`.
- A program that compiles without this change compiles to identical bytes.
- One place decides which variables are retyped; no reader has a special case.

## Not covered

Still a type error:

- A read that may see either type: `if (c) y = "a"; return y;`.
- A variable that one function declares and another stores, or reads before the
  last store.
- `x += "a"` for a number `x`, before another read of `x`.
- `let y = 1; y = id("a")`, where the checker knows nothing about the value.
- A retyped string that is taken apart (`const [c] = x`, `f(...x)`) or names a
  property (`{ [x]: 1 }`): codegen reads the slot there without its type.
- Retyped properties, elements and default parameters, a variable that also holds
  an object, a bigint or a symbol, a JSDoc type, and every TypeScript file.

Unchanged where type errors do not reject a program (`skipSemanticDiagnostics`,
several files): the variable's own value is right there (#7337), but what flows
from it keeps the initializer's type. #8524 covers results and `typeof` there.

A program that is accepted now can meet a defect that the plain value has on main
too: `[3, true]` holds `1` for `true`, `[undefined, 2]` loses its `undefined`,
`new Set("ab").size` is `0`, `h("one")` for `function h(p = 2)` answers `NaN`, and
`new Map([["b", 1]]).get("b")` is wrong. One more follows from TypeScript: it
takes a `switch` over `true` and `false` for exhaustive even where the value is an
array element that does not exist.
