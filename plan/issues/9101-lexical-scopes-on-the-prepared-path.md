---
id: 9101
title: "Prepared path: closures in the head of a `for`, names a block or a `switch` body declares again, `let` before a line break"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: block-scoping
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8477, 8490, 8952, 6836]
assignee: "ttraenkler/lane-scopes"
---

# #9101 — Lexical scopes the Prepared path refuses

## Problem

23 test262 files pass on the ordinary pipeline and fail on the Prepared path (main 26ca525146, measured 2026-12-24: 0 of
23 pass).

```js
for (let i = 0; fs.push(() => i), i < 5; i++) {}   // refused: a slot has no capture field
function f() { var c = 1; { const c = 2; } }       // refused: redeclaration of 'c'
switch (0) { default: let x = 2; }                 // the same beside an outer x
for (let x = 0; x < 9; x++) { let x = "s"; }       // refused: mutable binding 'x' (string) has no slot
var [...{ length }] = [1, 2, 3];                   // refused: no slot its value fits
{ class x {} } x;                                  // refused: x is not in scope (a ReferenceError)
if (0) let⏎{}                                      // refused: a pattern without an initializer
```

## Implementation Plan

| Cause | Change | Module |
| --- | --- | --- |
| A closure in the head shares the copy of one iteration (§14.7.4.4) | `sharedStorage` answers `cell` for a loop whose head captures a written name; `lowerSharedHeadLoop` makes the cells of each iteration and orders its steps | `functions/shared-bindings.ts`, `functions/loop-iteration-bindings.ts` |
| A `switch` body hid nothing | `hideShadowed` takes a `CaseBlock` | `bindings/block-shadowing.ts` |
| A `var` whose name a block declares too was bound where it stands, and refused | the function's entry binds it (`bodyBindings`) | `functions/function-hoisting.ts` |
| Whether a local is written was decided by its name alone | where it has no slot, `mayBeWritten` asks for the binding itself; `sharedStorage` asks the same | `functions/shared-bindings.ts` |
| A pattern's `length` leaf had no box | boxed as a number | `from-ast.ts` |
| A class of a block counted as a global | `mayIntroduceGlobal` | `realm/declared-name-binding.ts` |
| TypeScript parses `let⏎{}` in place of a statement as a declaration | a `;` after it: on the Prepared path a mask that keeps the offsets, with the lines of the input; on the ordinary path (`compile()`) an insertion with a position map | `compiler/let-statements.ts`, `compiler/script-source.ts` |

One copy of the head's bindings serves an update, the condition after it and the body after that. So a loop with a shared
head runs these three in one step of the frame that `for-of` uses (`lowerLoopFrame`):

```
kept = copy of the initializer's cells          // a closure of the initializer keeps the first ones
loop { cells = copy of kept; if (started) update; started = true; if (!condition) break; body } continue: kept = cells
```

The old code read for this: `src/codegen/statements/loops.ts` (#1453, `findHeadBindingsCapturedByClosures`), which also
copies the cells once before the first test and then before each update. It swaps the cells in Wasm locals; here they
are SSA values of one step. #6836 (`for-head-parser-compat.ts`) is the model for the `let` statement. Any other loop
keeps its lowering.

### Acceptance criteria

- The same answers as Node, or a refusal; programs without these forms keep their bytes.
- Quality: no second mechanism beside `hideShadowed` and `sharedStorage`; the discriminant and the tests of a `switch`
  each get their own host in place of a scope that is filled later; `from-ast.ts` does not grow.

## Result

- test262, Prepared path standalone, 2026-12-24 against main 26ca525146: 22 of the 23 files pass (0 before). None of the 90
  other files of the same directories is lost, and a sample of 650 more (statements, block scope, function code, Annex B)
  has the same verdicts on both.
- `scripts/prepared-byte-identity.mts`: all 805 programs as on main.
- `tests/issue-9101-lexical-scopes.test.ts` compares with Node, on both backends for one loop. The refusals that
  `tests/issue-8489.test.ts` and `tests/issue-8490.test.ts` pinned for a closure in the head are agreements now.

## Not done

- `leave/outermost-binding-updated-in-catch-block-nested-block-let-declaration-unseen-outside-of-block.js` needs
  `eval('xx')` with code text.
- A `let` before a line break inside a function is refused, since the function's text would show the added `;`.
- `src/ir-option/compile.ts` (the `ir` option) compiles files that carry no Script goal, so neither the `let` nor the
  HTML-like comments are rewritten there. A program of several files (`compileMulti`) has neither either.

Refused, as on main:

- `for (let i = i + 1; …)`, and a closure that stands before its name's declarator in the head;
- `[a, b] = [b, a + b]` as the update of a head with closures that binds a pattern (`let [a, b] = [0, 1]`); after
  `let a = 0, b = 1` it runs;
- `(c, g = () => c) { var c = 2; { let c = 3; } }`, a parameter that the parameter list's closure shares;
- a second `var [d]` inside a block;
- a shared head inside `with`.
