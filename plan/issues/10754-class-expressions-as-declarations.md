---
id: 10754
title: "Structs: a class expression that runs once is known as well as a declaration"
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9658, 10182, 10400, 10700]
---

# #10754 — A class expression that runs once is known as well as a declaration

## Problem

esbuild and other bundlers write `var X = class { … }` or `var X = class _X { … }` instead of `class X { … }`. The object
flow finds the same layouts in both spellings, but only declarations get structs, typed methods and direct calls:

- `isClassCode` took a class expression only with a stable binding of its own and nothing but `new X(…)` around it (#10400).
- Code that names its own class (`_X`) closes over that name, so it could have no body for direct calls.

The bundles of "Are We Fast Yet" needed 10.7 times as long as V8 (geometric mean), rewritten with declarations about half
of that. nbody alone took 3,493 ms, V8 65 ms.

## Implementation Plan

- `names-of-one-run.ts` decides whether code runs once (`runsOneTime`: in no loop, and in no function or class but
  functions that are only called where they stand). A class expression there exists once, as a declaration at the top does.
  `sealed-callables.ts` asks this (`isClassOfOneRun`) in the two places that asked `isTopLevelClass`.
- Such a class's own name is one more name of one run (`ownName`): it lives in a global that `emitClassValue` fills once
  the class is there. Not where the class's own definition (keys, heritage, static parts before the end) uses the name, as
  that has to throw before then.
- `sealed-units.ts`, `sealed-program.ts`: code of the fields of a class expression belongs to the unit around it. Bodies
  that derive from one unit are numbered by unit, not by function.
- `from-ast.ts`: an initializer of a class expression can hold bodies for direct calls, as a method can.
- Removes the second proof for class expressions: the walk over aliases and arrow parameters in `local-classes.ts`
  (`useOfClass`, `onlyConstructs`). What is left there answers one question, whether a class is unused.
- `built-ins.ts`: `split` and `matchAll` make an instance of a pattern's species. #10400 guarded against that with its
  narrow uses; the flow now knows it (`MAKES_ANOTHER_PATTERN`).
- Done when the four spellings of a class (declaration, `const`, `var` with another own name, inside a function that runs
  once) have the same structs and the same direct calls, and the affected tests pass as on main.

## Result

Time in ms, V8 about 65 to 130, one run each, 2026-12-31, main 383d9596e5:

| Program (the class expressions as esbuild writes them, without `__commonJS`) | before | after |
| --- | --- | --- |
| nbody, `var X = class` | 3,493 | 86 |
| nbody, `var X = class _X` | 3,668 | 84 |
| nbody, in a function that runs once | 6,412 | 109 |
| richards | 3,878 | 339 |

The bundles as they are stay as slow: esbuild also wraps each module in `__commonJS`, which is the next step (#10771).

Tests: `tests/issue-10754-class-expressions.test.ts` compares the spellings with a declaration, and the own name of a class
with the JS engine in 15 situations on both backends. `tests/issue-10400-top-level-class-expressions.test.ts` names the
structs that each row has now. `tests/issue-9508-instanceof-of-structs.test.ts` has one more proof in a row with a `let`.

Not changed, and the same on main: `"a,b".split(new D(","))` with a class `D` that extends `RegExp` traps.
