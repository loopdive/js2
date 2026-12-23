---
id: 8869
title: "Type view: follow objects, methods and built-ins, so that no name of Acorn stays open"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8839, 8861]
---

# Which object, which method

## Problem

The type view of 8839 left 1,056 of the 1,478 names and results in Acorn open, and an experiment that joined all
properties of one name over the whole file still left 490. The remaining ones go back to one question: which object is
this? Properties and methods of the same name were not told apart by object, and built-in methods had no result.

Project lead's goal (2026-12-23): from 490 to 0.

## Implementation Plan

- **One analysis of the whole file instead of a solver per question.** `scripts/lib/type-view/analysis/` runs the file
  on abstract values: one object for each place that creates objects, a set of types for each property, and calls that
  go to the functions a value can be. Only code that something reaches is run. Rounds repeat until no place gets a new
  type (`Growth`). It replaces the fixpoint of 8839, which had a case for each way a value can arrive.
- **Modules, one concern each:**

  | Module | Concern |
  |---|---|
  | `known.mts` | the set of types a value can have, and the operators on it |
  | `objects.mts` | an object: properties, accessors, elements, prototype |
  | `functions.mts`, `constructor-fields.mts` | functions and classes as objects; fields a constructor always stores |
  | `evaluation.mts`, `statements.mts`, `stores.mts`, `definitions.mts` | walking expressions, statements, assignments, functions and classes |
  | `names.mts`, `source-index.mts` | variables, and what can reach them without spelling them |
  | `program-flow.mts` | reading, storing, calling, iterating |
  | `built-ins.mts`, `built-in-results.mts`, `built-in-constructors.mts` | the objects of the language, read off the running engine, and tables of what their functions give |
  | `outside.mts` | what unknown code does with the values it gets |

- **Reuse:** the binding facts of `src/shared/binding-writes.ts` and `intrinsic-prototype-writes.ts`, and the operators
  and the display of 8839.
- **Display:** `never`, "no value ever reaches it", is told apart from `any`, which means open.
- **Quality criterion:** nothing under `src/` changes, so a normal compile gives the same bytes. No module over 400
  lines, and a built-in is one row in a table.

## Result

Acorn 8, 2026-12-23, on main abdaae065a:

| Names, parameters and results | before (8839) | as a library | as a program with one call |
|---|---|---|---|
| all | 1,478 | 1,478 | 1,479 |
| open | 1,056 | 342 | **0** |
| never reached | – | 1 | 23 |
| open expressions | 8,951 of 15,501 | 1,962 of 15,501 | 0 of 15,512 |

"As a program" is the same file without its exports, with
`parse("var a = 1", { ecmaVersion: "latest", sourceType: "module", locations: true, ranges: true })` at its end. A
library keeps open types because of its callers: `new Parser(options, input, startPos)` can be called with anything, and
what is stored from there spreads. To see a library as one program uses it, drop the exports, append the calls and end
the file with `export {}`.

**Checked by running it.** Each expression with a stated type was wrapped in a check:

- Acorn as a program parsed itself, `prettier/index.mjs`, `typescript.js` and eleven small programs: 12,258 of 15,429
  checked places reached, no value of another type. As a library: 10,774 of 13,458 reached, none.
- Ten samples of test262, each of 500 to 1,500 runnable programs. The first ones gave about 50 wrong claims, all in rare
  parts of the language (species constructors, `super` in an object literal, a `then` of its own, …). Each was fixed; the
  last sample had one in 651 programs, fixed too. Another sample would likely find another rare one.

## Limits

- The file is the whole program. Code outside it calls the functions it is handed with any values and may return the
  objects it is handed, but stores nothing in them and does not keep them for later.
- Outside code calls a constructor with `new`, and a method on objects that have it.
- An unknown key is taken to be none that the language gives every object (`constructor`, `__proto__`). Symbols are not
  told apart.
- The types of one function are joined over all its calls, and a variable has one type for its whole life.
- A built-in without a row in the table gives an open value.
- The analysis takes 2 to 3 seconds for Acorn. It is a tool; the compiler does not use its types yet. That is the next
  step, on the flow analysis that comes with the Acorn work (8861).
