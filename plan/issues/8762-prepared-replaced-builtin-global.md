---
id: 8762
title: "Prepared: a program that replaces a built-in global (`globalThis.Symbol = …`) loses every use of that name"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-e
created: 2026-12-23
updated: 2026-12-24
priority: medium
horizon: m
sprint: current
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
related: [8213, 8551, 8679, 8751]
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

## Implementation Plan

- `builtinGlobalFacts` (`src/ir/realm/builtin-global-binding.ts`) already splits the names the global object stores
  (`stored`) from those a bare name reads from it (`live`), and the reads, calls and `typeof` of a live name are lowered.
  A built-in the program writes and declares nowhere joins `stored`. It is then `live`, because the write may reach it.
- `unboundProgramGlobal` answers "global-object" for a live name although a write of it exists: the write goes to the
  property the read asks for.
- A top-level `globalThis.k = v` makes the checker give `globalThis` a symbol of its own (a JS expando). #9014 accepts
  it on main, so nothing is needed here.
- The object tag of `Object.prototype.toString.call(v)` is folded for any `Object` no source binds. It asks for a live
  name too, else it would ignore the replacement.
- A literal `Function("…")` site in a program that replaces `Function` reads the global when it runs: the guard of #7487
  (`guardedSites`) also covers a name the global object holds. Without this, the site compiled as an ordinary call and
  the built-in stopped on it.
- Reused: the set, the plan field and the lowering of #8679. No new plan field, instruction or runtime function.
- Acceptance, correctness: the ES2026 file passes, no file that writes or reads globals by name is lost, a program that
  replaces a built-in in JavaScript answers as node or stops.
- Acceptance, quality: the change stays in this module but for one condition each in `from-ast.ts` and `literal-dynamic-code.ts`, and adds no second analysis of writes.

## Result

Own runs of 2026-12-24, Prepared path:

- On main 65b90ccfef with #8982, 308 of the 310 ES2026 files outside Temporal pass, among them
  `Array/fromAsync/asyncitems-uses-intrinsic-iterator-symbols.js`. The other two need a second realm (#8781).
- On main c83ff4cc18 with #8978:
  - 111 test262 files that write a global by a member, or are in the `global` and `global-code` directories: none lost.
  - 35 programs that replace a built-in, against node: none agrees on main, 29 do now, the other six stop (below).
  - The 805 programs of `scripts/prepared-byte-identity.mts`: the same output as without the change.
- After the merge with main 009190de2f, 14 programs that replace `Function`, 12 of them beside a literal `Function("…")`, against
  node: all agree. Three cases of `issue-7487-prepared-literal-function` expected a refusal and compare with node now.
  Six cases of `issue-7980-annexb-eval-admission` expected one too, five of them red on main already: three compare
  with node, three stop at run time.
- Tests of #8754 and #8806 expected such a program to stop. They compare with node now.

## Still open

- `delete Function; Function("…")` stops at run time where the program names `Function` in no other way; node throws a
  ReferenceError.
- Where the entry is not compiled as a Script, a literal `Function("…")` beside a write of `Function` stops at run time.
  Main refuses the program. The guard exists for Scripts only.
- A TypeScript function whose result type is inferred from a built-in keeps that type:
  `function g(a: number) { return Math.max(a, 1); }` answers NaN once `Math` is replaced by one whose `max` returns a
  string. Main gives the same wrong answer for `(Math as any).max = …`, and stopped for a replaced `Math`.
- `Math.PI` beside `globalThis.Math = {…}` stops at run time where `Math` is still the built-in one.
- `Map = 5`, a bare assignment to a built-in: refused as before.
- `new` on a stored built-in (`const M = Map; globalThis.Map = f; new M(…)`) stops at run time. The same holds without a
  write for one read by key (#8679): `new (read(globalThis, "Map"))(…)`.
- `new Map([[1, 2]])` beside a store `this.Map = …` in any method: refused, because the argument is typed as the
  constructor's parameter. Before, every use of the name was refused.
- `globalThis.Map = function () { this.size = 9; }` beside `new Map().size` in a function fails inside TypeScript's
  checker ("Debug Failure" in `getConstructorDefinedThisAssignmentTypes`). Main refuses the program.
