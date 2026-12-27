---
id: 9943
title: "A function that nothing runs has no code in the module"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7354, 8948, 9782, 9878, 9902]
---

# #9943 — Functions that nothing runs

## Problem

A bundle holds every method of a class and every export of a CommonJS module, because a bundler can't tell which of
them run. js2 compiles them all: each is reachable through its function object, so wasm-opt keeps it too.

## Measured before (2026-12-27, main 831b99785 with #9878 and #9902)

The object flow of the whole program (#8948) tells which functions run. Share of the source in functions that it never
sees run, with an input that is a number:

| Bundle (esbuild) | Never run | Objects that unknown code may have |
| --- | --- | --- |
| semver | 42 of 173 functions, 33 % of the source | 0 of 900 |
| js-yaml | 0 | 266 of 878 |
| eventemitter3 | 0 | 36 of 118 |
| minimatch | 10 of 146, 8 % | 4 of 637 |
| marked | 18 of 140, 5 % | 0 of 923 |
| Acorn | 6 of 354, 0.4 % | 0 of 1,321 |

One value that the analysis does not know can be any object that unknown code has, so one such place keeps everything:

- eventemitter3: the copy of a CommonJS module's exports for an `import`. `Object.getOwnPropertyNames` of a function
  gave names that are not spelled.
- js-yaml: `Error.captureStackTrace(this, this.constructor)` had no row in the tables of built-ins.

## Implementation Plan

- `object-flow/objects.ts`: `ownKeys()` of a function also names `name` and `length` (`Shape.inherentNames`).
- `object-flow/evaluation.ts`: `modules[names(modules)[0]]` reads a name that the list has, by `listedNames` (#9878).
- `object-flow/built-ins/errors.ts` (new, next to the other tables): what V8 stores in an error, the row of
  `Error.captureStackTrace`, and the hook `Error.prepareStackTrace`, whose result was taken for a text before.
- `classes/sealed-program.ts`: `ProgramObjectFacts.neverRuns` hands on `Functions.isEverReached`.
- `prepared-program/program-source-units.ts`: such a function gets the abort body of #7354 U, which exists for functions
  that can't be lowered: its object, name and length stay, and running it would end the program instead of giving a wrong
  answer. `hasAbortBody` is the one question for both reasons.

- `tests/helpers/functions-that-run.ts`: marks each function that the analysis calls dead and runs the program in Node.
  A mark that runs is a fault of the analysis. No module is compiled, so a case costs 20 ms.

### What the comparison with Node corrected

A review with fresh context and the same comparison over test262 found places in the flow that answer "not known" and
lose what the value carries, so that a function that runs looked dead:

- the result of `yield*`, and what `return` and `throw` of a hand-written iterator give it
- `reason` of `Promise.allSettled`, `errors` of an AggregateError, `error` and `suppressed` of a SuppressedError
- the class of an error that the engine throws (`TypeError` and others, not only `Error`)
- `new.target`, which was read as `this.constructor`: `Functions.targetOf`
- private methods of an object that a parent constructor returns instead of `this`
- the names of bound and built-in-made functions: one `BuiltIns.functionShape` for all
- `__proto__` as a computed key, where the program has that text: `ProgramFlow.prototypeKeys`
- `Object.keys(o)[i]` past the end, where a prototype has something under that index: `nameInList`
- the text of a module's name in `import(x)`, and the options next to it
- accessors that the program defines on an object of the language or on one that it does not know
- `f() = 1`, which runs `f` before it throws
- a built-in under a name that the language calls: `toJSON: Date.prototype.toJSON` calls the object's `toISOString`

- methods that the language calls by name, stored under a key that is not spelled: esbuild's and TypeScript's helpers
  for class members do that with `toString` and `toJSON`
- `join` and `toISOString`, which `toString` of an array and `toJSON` of a date call
- `Error.prepareStackTrace`, also where it is set after the error was made, and the call sites that it gets
- own properties and accessors with the name `__proto__`; symbols where a copy does not spell its keys
- conversions of what bound functions and generators give, and of what a replaced `exec` gives

Node cannot show what it does not have: `Iterator.prototype.join`, `Iterator.zip` and seven more were taken for absent, so
their callbacks counted as dead. A compiled sample of test262 found it. The table of names now has them, and a test
compares it with the catalog of js2's realm (`tests/issue-8944-object-flow-in-compiler.test.ts`).

Not covered, because it would cost much and only code written against the analysis does it:

- a key `__proto__` that the program puts together or cuts out of a longer text. Taking each text that contains the word
  for such a key made the analysis of Acorn give up, because of one error message. Keys in JSON texts are covered.
- `f.arguments`, `getThis` and `getFunction` of a call site, and `(function () {}).constructor(text)`

A trap in such a body has no row that explains it: it would be a fault of the analysis, not code that is missing.

Acceptance:

1. `tests/issue-9943-functions-that-never-run.test.ts`: the code is gone where nothing runs it, and stays for each way
   in which the language runs a function implicitly. Both backends.
2. No function that runs in Node counts as dead, over all of test262's scripts and the cases of the test file.
3. eventemitter3 and js-yaml have at most a few objects that unknown code may have.
4. Quality: no second kind of body without code, no second list of names.
