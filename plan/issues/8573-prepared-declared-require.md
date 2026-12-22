---
id: 8573
title: "Prepared IR path: `const { x } = require(\"id\")` binds what the program's own `require` answers"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: modules
goal: ir-full-coverage
assignee: ttraenkler/nlib
related: [7354, 7667, 8477, 8384, 8244]
---

# #8573 — a `require` the program declares is a function like any other

## Problem

```js
function require(id) { return { x: id.length }; }
const { x } = require("abc");
function f() { return x; }          // Prepared path: identifier "x" is not in scope in f
```

The same program with the function named `rq` runs. TypeScript's binder decides by spelling: in a JavaScript file a
variable whose initializer is `require("…")`, or a member of it, gets an import *alias* symbol instead of a variable's,
also where `require` is a function or a parameter of the program. An alias has no `valueDeclaration`, so the module
binding has no home that a function finds, and the type of the name is the error type of a module that does not exist.

Node's `lib/path.js`, placed behind a `require` of the harness's own, stops at its first use of such a name
(`getLazy(...)`). The Prepared path has no CommonJS loader, so no `require` there is an import.

## Implementation Plan

**Measured** on main fa8a250c62, 2026-12-22, JavaScript mode, one source: of 31 programs about a `require("…")`, 6
print what node prints (the name is bound inside a function, only the start-up code uses it, or the pattern is nested).
The others stop by name: a pattern, a renamed pattern, a whole object, `require("…").x`; `const`, `let` and `var`; read,
called, `typeof`.

1. New module `src/checker/ordinary-require.ts`, one function `bindRequireResultsAsVariables(source)`: before the binder
   runs, take the JavaScript mark off the declarations it would turn into aliases (the variable, and each element of its
   pattern). The binder then gives them the symbols of ordinary variables. A source without the word `require` is not
   walked.
2. `analyzeMultiSource` calls it under a new option `requireIsOrdinary`, next to `jsDocIsComment`, which is the same kind
   of rule. The Prepared entry (`src/test262/test262-prepared-entry.ts`) sets both on the standalone target. No other
   caller sets it, so the ordinary pipeline sees what it saw.

Rejected: teaching each reader that an alias may be a variable. About 70 places in `src/ir` ask for a symbol's
`valueDeclaration`; one place that decides is smaller, and none can be forgotten.

Acceptance:

- these programs print what node prints, and the 6 still do;
- a `require` nobody declares is refused as before, and an ES `import` is untouched;
- programs without `require` keep their bytes;
- quality: the rule lives in one module, and no reader of symbols changes.

## Result

Measured on main fa8a250c62 against this change, 2026-12-22.

- The 31 programs: 6 → 26 print what node prints. The other 5 stop at something else, by name, before and after: two hold
  no top-level code, two have a top-level name without a storage rule, one calls a `require` nobody declares.
- Node 24.24's `lib/path.js`, unmodified, behind a `require` and `primordials` of the harness's own: with `??` on dynamic
  operands (#8384) and block shadowing (#8244), both open PRs, it compiles, and 505 of 505 calls of its functions answer
  as in node. Without this change the same tree refuses it at `getLazy(...)`.
- Bytes: 68 programs without `require` that compile, and the first 120 rows of `scripts/prepared-byte-identity.mts`, are
  unchanged.
- `check-loc-budget` reports `src/ir/from-ast.ts` 10 lines over its budget on clean main; this change does not touch that
  file.
