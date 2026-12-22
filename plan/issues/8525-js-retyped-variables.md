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
loc-budget-allow:
  # 2026-12-22: a type for the `typeof` result on WASI, and one condition in an admission test.
  - src/codegen/typeof-delete.ts
  - src/codegen/expressions/new-super.ts
func-budget-allow:
  # 2026-12-22: the same five lines, at the call whose result they type.
  - src/codegen/typeof-delete.ts::compileTypeofExpression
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
  files that a store gives another kind of value, declares them `any`, and has a
  new program check the same parsed files.
- It reuses `identifierWritesOf` for what a store is, and `identifierWriteTag`
  (the verdict that widens the slot) for a store that names no value.
- All five analyzers go through it: single source, multi source, files on disk,
  and the two incremental services.
- An incremental service parses a retyped file anew after an edit. An
  incremental parse would reuse the old tree, with a type the new text may not
  justify.
- A JSDoc type is the author's statement and stays checked. So do properties,
  elements and arguments, and every TypeScript file.
- Another object shape, or `null` in an object variable, keeps the typed slot.
- WASI: the native `__typeof` result is typed as the string it is. The printer
  writes `[object]` for an opaque reference.
- `new x()` for a variable declared `any` uses the runtime construct driver, as
  a parameter does. It constructs what the variable holds and throws the
  TypeError that main folded from the initializer's type.
- These two are the only changes to the frozen emitter; the user asked for the
  fix.

This replaces #8524, which taught a dozen files of the frozen emitter about
retyped results and still missed elements, properties, generators and Promises.

### Acceptance criteria

- A retyped variable compiles without a flag and reads the same as in Node
  wherever its value flows, or the compile fails.
- Programs without a retyped variable compile to identical bytes.
- One place decides which variables are retyped; no reader has a special case.

## Not covered

- `let y = 1; y = id("a")`, where the checker knows nothing about the stored
  value: the variable reads right, a function that returns it answers `NaN`, as
  on main. Declaring these `any` too would take the types from 30 variables of
  Acorn, among them the tokenizer's position.
- `new x()` where `x` holds `Date` or `Array`, or was initialised with a function
  and then stored a number. Main fails on these too.
- Retyped object properties, array elements and default parameters.
