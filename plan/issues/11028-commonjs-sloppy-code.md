---
id: 11028
title: "The code of a CommonJS file compiles as strict code"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: commonjs
goal: npm-library-support
sprint: Backlog
related: [10231, 11027]
---

# #11028 — The code of a CommonJS file compiles as strict code

## Problem

js2 links a CommonJS file by making an ES module of it, and then took its code for strict, as a module's is. In Node it is
sloppy unless it says `"use strict"`:

| | Node | js2 before |
| --- | --- | --- |
| `name = 5` without a declaration | makes a global | ReferenceError |
| `this` of a plain call | the global object | `undefined` |
| a write to a frozen object | does nothing | TypeError |
| `arguments[0] = 9` | changes the parameter | does not |
| a function declared in a block | also in the function around it | only in the block |

Found in the own tests of ms (issue 11027): they begin with `expect = require('expect.js')`, so none of the 49 ran.
Issue 10231 describes the last row for `.cjs` files.

## Implementation Plan

One rule in one place: a module's code is strict, except where js2 made the module of a sloppy CommonJS file.

- `src/cjs-module-loader.ts` and `src/resolve/cjs-loader-graph.ts`, which make these modules, begin them with the
  directive `"__cjs_sloppy"` (`src/shared/contracts/cjs-loader-abi.ts`). A file that says `"use strict"` keeps its own
  prologue. A directive needs no side table between the resolver, the checker and the IR, and does nothing elsewhere.
- `isStrictModule` in `src/shared/is-strict-function.ts` reads it. `isStrictContext`, `preparedCodeStrictness` and
  `script-var-properties.ts` ask it in place of `isModuleSourceFile` and `ts.isExternalModule`.
- The top of a module can't bind the function of a block outside of it. An imported file that needs this takes the form
  with a function around its code, which the loader has already.
- A large module that is cut (`src/ir-option/file-pieces.ts`) gives each piece the directive.
- The audit of `--reach` kept a set of the sloppy files for the same question. It reads the directive too, and the set
  with its parameter and its field is gone.

### Acceptance criteria

- The programs of `tests/issue-11028-commonjs-sloppy-code.test.ts` answer as in Node.
- One answer for all readers of strictness, and `src/ir/` gains no code line.

## Result

Done as planned. Five programs of the test answer otherwise without the change.

Still open, in issue 10231: the program's own entry file calls, at its top, a function that a block there declares. That
call stops with an error that names it (before: a ReferenceError), because the entry has no function around its code. Its
other code is sloppy now.
