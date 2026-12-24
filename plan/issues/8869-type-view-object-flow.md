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
related: [8839]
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
  | `known-types.mts` | the entry: repeats rounds until nothing is new |
  | `evaluation.mts`, `statements.mts`, `stores.mts`, `definitions.mts` | walking expressions, statements, assignments, functions and classes |
  | `names.mts`, `source-index.mts` | variables, and what can reach them without spelling them |
  | `program-flow.mts` | reading, storing, calling, iterating |
  | `built-ins.mts`, `built-ins/` | the objects of the language, read off the running engine, and one table per area of what their functions do |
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
| open | 1,056 | 1,025 | **0** |
| never reached | – | 1 | 25 |
| open expressions | 8,951 of 15,501 | 8,570 of 15,501 | 0 of 15,512 |

"As a program" is the same file without its exports, with
`parse("var a = 1", { ecmaVersion: "latest", sourceType: "module", locations: true, ranges: true })` at its end and
`export {}` behind it. That is what a compiler sees that has the whole program. As a library, Acorn exports its classes,
so that any caller can call each of their methods with anything, and nearly every type stays open. That is no weakness
of the analysis: a plugin can do it.

**Checked by running it.** Each expression with a stated type was wrapped in a check:

- Acorn as a program parsed itself, `prettier/index.mjs`, `typescript.js` and eleven small programs: 12,258 of 15,429
  checked places reached, no value of another type. As a library: 5,531 of 6,850 reached, none.
- Samples of test262, each of 500 to 1,500 runnable programs. They gave about 55 wrong claims, all in rare parts of the
  language (species constructors, `super` in an object literal, a `then` of its own, …), each fixed. The last sample,
  878 programs that were not used before, had none.
- `tests/helpers/type-claims.ts` does the same for small programs. `tests/issue-8869-object-flow.test.ts` runs it on
  about 150 of them, each as a script and as a module.

**Review by an agent without this context.** It wrote 149 small programs, and 63 of them got a wrong type: objects that
come out of a `Map` loop, `Object.entries` or `flat`; methods of objects that code outside the file gets; accessors
behind a field that seemed to be always there; built-in methods under a computed name; types that depended on the
environment the tool runs in; `yield*`, holes, `Reflect` and more. The causes are fixed, and 148 are right; the last one
is the first limit below. Chains of array methods took exponential time and now take milliseconds. The programs are the
fixtures of the test, because the tests did not notice when single rules were removed. 17 rules were then removed one by
one, and the tests fail for each.

## Limits

- An unknown key is taken to be none that nearly every value has (`constructor`, `toString`, …): counting words in an
  object is wrong for the word "constructor". Symbols are not told apart.
- The file is the whole program. Code outside it calls the functions and methods it gets with any values, and may
  return the objects, but it stores nothing in them.
- Outside code calls a constructor with `new`, and a method on objects that have it.
- The types of one function are joined over all its calls, and a variable has one type for its whole life.
- A built-in without a row in a table gives an open value.
- What the compiler proves is taken over, unless the file shows another type. So `JSON.stringify(undefined)` is shown as
  a string, as the compiler holds it.
- The analysis takes 1.5 seconds for Acorn as a program and 3 as a library. It is a tool; the compiler does not use its
  types yet. That is the next step, on the flow analysis that comes with PR 8393. An expression with some 2,000 operands
  overflows the stack, here as in the compiler.
