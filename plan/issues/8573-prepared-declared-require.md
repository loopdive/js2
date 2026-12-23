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
   walked, nor is a TypeScript one, where the binder makes no such alias.
2. A top-level declaration among them also gets the type `any`, which its alias had. The storage of a top-level `const` or
   `let` follows from its checker type, and an inferred number or string has no room for the dynamic value the program
   computes (`const q = rq("a").x` is refused on main). PRs 8471 (#8436) and 8547 (#8508) give that rule to every
   binding; this change does not repeat it. A local of a function keeps its inferred type: its storage follows from its
   values, and an annotated local is not widened for `q += "d"`.
3. `analyzeMultiSource` calls it under a new option `requireIsOrdinary`, next to `jsDocIsComment`, which is the same kind
   of rule, between the syntax check (a JavaScript file may not hold an annotation) and the first use of the checker. The
   Prepared entry (`src/test262/test262-prepared-entry.ts`) sets both on the standalone target. No other caller sets it,
   so the ordinary pipeline sees what it saw.

Rejected: teaching each reader that an alias may be a variable. About 70 places in `src/ir` ask for a symbol's
`valueDeclaration`; one place that decides is smaller, and none can be forgotten.

Acceptance:

- these programs print what node prints, and no program that runs on main is refused;
- a `require` nobody declares is refused as before, and an ES `import` is untouched;
- programs without `require` keep their bytes;
- quality: the rule lives in one module, and no reader of symbols changes.

## Result

Measured on 2026-12-22, main 70086d3158 against this change merged with it.

| Programs with a `require("…")` | As in node before | After |
|---|---|---|
| The 31 of the plan | 6 | 26 |
| 156 about storage: numbers, strings, booleans, objects; top level, block and function; read, written, captured | 118 | 129 |
| 109 of the review | 68 | 95 |

- No program that runs as in node on main fails with this change. The rest stop by name, except two whose
  generated test code differs from node on both sides alike.
- `function require(i) { return { x: i.length }; } const { x } = require("./b.js")` beside a real `b.js` answers 6; main
  answers 70, the value `b.js` exports.
- Node 24.24's `lib/path.js` behind a `require` and `primordials` of the harness's own: 505 of 505 calls of its functions
  answer as in node, with one inner `const start` renamed. Unmodified it needs block shadowing (#8244, open PR), and then
  answers the same 505.
- Bytes: 81 programs that compile and do not bind a `require` result are unchanged.

Still refused, as with any other function: `let q = require("a").x; q = q + 1` at the top level ("no exact typed
storage", #8508), and `const q = rq("a").x` under another name (#8436, #8508).

## Review

1. *The inferred type of the binding refused programs that run on main* (`const q = require("a").x`, a whole string, a
   getter's answer; module and script goal). Reproduced. Fixed by step 2 of the plan; with #8436 or #8508 on main, step 2
   can go.
2. *Tests covered one failure only.* Added nine module bindings in both goals, the local that takes a string, and the
   declared `require` beside a real `./b.js`.
3. *The predicate also matched `require(id)` and `require(a, b)`*, which the binder leaves alone. It now asks for exactly
   one string literal, as the binder does.
