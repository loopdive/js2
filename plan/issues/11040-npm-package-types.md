---
id: 11040
title: "Check what the popular npm packages return against their type definitions"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: npm-compat
goal: npm-library-support
sprint: Backlog
---

# #11040 — Check what the popular npm packages return against their type definitions

## Problem

Thomas, 2027-01-01: "Also pull in their typescript definitions or source alongside their original unit tests and find a
way to do this automatically for all packages if possible so the compiler can leverage those during compilation for
efficiency and after for testing".

## What the types bring the compiler

Nothing measurable for the arguments of public functions, so this issue changes no compiler file. One program per
package calls a function in a loop, once with an argument of unknown type and once with one whose type js2 can prove.
Standalone WasmGC, optimized, median of 11 rounds in a shared cloud container, 2027-01-01, main 6fe3b0ba9:

| Package       | unknown type | known type | bytes, unknown | bytes, known |
| ------------- | -----------: | ---------: | -------------: | -----------: |
| ms            |       405 ns |     407 ns |        149,610 |      141,303 |
| strip-ansi    |       105 ns |     113 ns |        131,056 |      130,733 |
| color-convert |       283 ns |     290 ns |        435,634 |      435,682 |
| semver        |     2,984 ns |   3,043 ns |      1,064,589 |    1,064,669 |

Not measured: types of objects and their fields. A declared type may be wrong (see below), so the compiler could use one
only as a guess that it checks; #9019 dropped the option to believe them.

## Implementation Plan

- `tests/dogfood/own-tests/types.mjs` finds the definitions as TypeScript does: those in the package, otherwise
  `@types/<name>`, pinned in `package.json`. All 53 popular packages have some. A test file that imports one file of its
  package by a relative path gets the definitions of that file.
- It describes each exported function as data. The test files then import a module that hands on the package with its
  functions wrapped (`frameworks/returns.js`). A call whose arguments fit a signature has to return what the first such
  signature says.
- The checks run after all tests and report apart from them (`types` in the report), merged over all programs that a package is
  split into. Node decides whether a function counts: one that no test calls, or whose definitions are wrong, does not.
  Neither does one whose return type is `void`, `any` or `unknown`.
- `run.mjs --types` switches this on and writes `own-tests-<name>.types.standalone.json`. That is not the package's
  score: the wrapped functions are other objects, so a few original tests that compare functions fail in Node.

Reused: the registry, the runner and its reports of #11027.

Not covered:

- methods of classes and of exported objects, constructors, values inside promises and maps, index signatures;
- objects more than two levels deep, or one level where two give more than 500,000 characters (`@babel/types`);
  unions of more than 30 types;
- imports of `name/file`, and imports in helper files of the tests;
- a package with a CommonJS and an ES module build: an import by its name gets the one that `main` names.

## Result

In Node (2027-01-01, 42 packages): 118 functions of 25 packages return what their definitions say, and the tests do not call
102 more as declared. Six do not fit: `ms("☃")` gives `undefined` where a number is declared, four functions of semver
return a `SemVer` without the declared method `inspect`, and `createWebSocketStream` of ws (cause not looked into).

Compiled by js2 (standalone WasmGC), all original tests and all checks pass for path-key (1 and 1),
escape-string-regexp (3 and 1), glob-parent (19 and 1) and mime-types (47 and 4).

Review by an agent with fresh context: eight findings. Six are fixed: double counting over split programs, lenient checks of
built-in classes, tuples, `true` and overloads, functions whose type says nothing, and functions on a callable CommonJS
module. Two are limits stated above.
