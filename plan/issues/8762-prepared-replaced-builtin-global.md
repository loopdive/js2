---
id: 8762
title: "Prepared: a program that replaces a built-in global (`globalThis.Symbol = …`) loses every use of that name"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
sprint: backlog
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
related: [8551, 8679, 8751]
---

# #8762 — a built-in global the program replaces

## Problem

```js
const original = globalThis.Symbol;
const key = Symbol("iterator");       // direct call to "Symbol" has no exact AST-site plan
globalThis.Symbol = { iterator: key };
globalThis.Symbol = original;
```

On the Prepared path (main 60e79b10b5, 2026-12-23) no use of a name compiles once the program writes it:

| Program | Answer |
|---|---|
| `globalThis.Symbol = …` and a call `Symbol()` | refused: no exact AST-site plan |
| `globalThis.Math = …` and a read `Math.abs(-1)` | refused: identifier "Math" is not in scope |
| `globalThis.Symbol = 5`, no other use of the name | run-time abort: an unmodelled property of the global object |
| `globalThis.Symbol` read, nothing written | the same abort |

Cause: a written name is no longer the pristine built-in (`pristineBuiltinGlobal`), and nothing else answers it. The
global object does not hold it as a property.

## Files

- `built-ins/Array/fromAsync/asyncitems-uses-intrinsic-iterator-symbols.js` (ES2026), the only one that writes
  `globalThis.X =`, by a text search of test262.
- Five that assign the bare name of another built-in: `built-ins/global/10.2.1.1.3-4-22.js` (`Object`),
  `10.2.1.1.3-4-27.js` (`Number`), `built-ins/Object/getOwnPropertyNames/15.2.3.4-2-4.js` (`Array`),
  `staging/sm/Array/from_constructor.js` (`Array`), `staging/sm/Iterator/prototype/map/clobber-symbol.js` (`Symbol`).
- Nine that assign `eval`: `language/directive-prologue/14.1-4gs.js` and `14.1-5gs.js`, two in
  `language/expressions/assignmenttargettype/`, three `language/statements/function/enable-strict-via-*.js`,
  `language/expressions/call/tco-non-eval-global.js`, `staging/sm/extensions/cross-global-eval-is-indirect.js`. In strict
  code that is an early error, which needs nothing from here.

## Direction

- PR 8652 (#8679) collects the global names a program reaches by key (`src/ir/realm/global-names-by-key.ts`) and holds
  them on the global object. A name the program writes joins that set and becomes an ordinary property there. Its bare
  reads and calls then read that property; every other name stays as it is.
- After that, look whether a program that names an unheld `Symbol` can still occur, and with it the limit in
  `sharesConverting` (#8585).
