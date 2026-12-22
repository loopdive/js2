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
  # 2026-12-22: a type for the `typeof` result on WASI, two union conditions, and one diagnostic predicate's call.
  - src/codegen/typeof-delete.ts
  - src/codegen/closures.ts
  - src/compiler.ts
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
  files that hold primitives of several types, declares the union of what they
  hold (`number | string`), and has a new program check the same parsed files.
- It repeats until nothing changes: in `z = y`, `z` holds what `y` turned out to
  hold.
- A union, not `any`: the checker narrows it, so `x.toFixed(2)` before the store
  still is a number's method, and a value that flows into a number's property or
  array is still an error instead of a silent `NaN`.
- It reuses `identifierWritesOf` for what a store is and `identifierWriteFact`
  for what it stores.
- A variable that also holds an object is left alone, as on main. So are a JSDoc
  type, properties, elements, arguments, and every TypeScript file.
- All five analyzers go through it: single source, multi source, files on disk,
  and the two incremental services. An incremental service parses a retyped file
  anew for the next program, because its types follow from every file.
- `y += "a"`: TypeScript checks the result against the narrowed type, not the
  declared one. `argument-diagnostics.ts` treats that as the false positive it
  is.

Three small changes in the frozen emitter; the user asked for the fix:

- WASI: the native `__typeof` result is typed as the string it is. The printer
  writes `[object]` for an opaque reference.
- `() => y` boxes a union result as `() => { return y; }` does.
- A `.then` callback takes a union parameter as it takes a tuple. The cast
  trapped, in TypeScript too.

This replaces #8524, which taught a dozen files of the frozen emitter about
retyped results and still missed elements, properties, generators and Promises.

### Acceptance criteria

- A variable that holds several primitive types compiles without a flag.
- No program that main compiles and runs right gets worse, with or without
  `skipSemanticDiagnostics`, from one file or several.
- One place decides which variables are retyped; no reader has a special case.

## Not covered

- `let y = 1; y = id("a")`, where the checker knows nothing about the stored
  value: the variable reads right, a function that returns it answers `NaN`.
- A variable that holds an object and then `null`, or a number and then an
  object: still a type error, as is a retyped property or element.
- What fails for a plain string on main fails for a retyped one:
  `isNaN("one")` is a type error, `h("one")` for `function h(p = 2)` answers
  `NaN`, and `const { [0]: c } = "one"` answers `null`. `const [c] = y` answers
  `null` for a retyped `y`.
- `let s = "5"; s++;`: TypeScript keeps `s` a string after `++`, so an array
  built from it reads back `undefined`, as on main.
