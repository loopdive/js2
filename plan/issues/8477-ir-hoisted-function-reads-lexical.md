---
id: 8477
title: "Prepared IR path: a hoisted function that reads a let or const of the code around it"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: lexical-bindings
goal: ir-full-coverage
sprint: current
related: [7554, 8244, 8385]
---

# #8477 — a hoisted function reads a `let` or `const` of its block

## Problem (measured)

```js
function outer(x) {
  let self = x;
  function inner() { return self; } // refused: identifier "self" is not in scope in outer__closure_0
  return inner();
}
```

With `var self` it compiles. A function declaration's closure is made at entry of its body or block
(`functionEntry`, `bindHoistedCell` in `from-ast.ts`), and `hoistedBodyNames` (`functions/function-hoisting.ts`) makes
cells at entry for `var` names only. A `let`, `const` or `class` binding is made where its declaration stands, so the
closure finds none.

`ir-all.jsonl` (Prepared run of the whole corpus, 2026-12-21, 48,735 rows): about 20 files show this refusal, in
`Array` and `TypedArray` (`resizable-buffer*`), `language/block-scope` and the TDZ tests of `let` and `const`. That is
a lower bound: a file refused earlier for another reason does not show it. In the census of #8385 (2026-12-22,
ea857f1c8e) it blocks up to 8 of 1,463 files. Most of the 3,698 rows with "is not in scope" are missing globals
(`Temporal`, `Atomics`) and no part of this issue. The pattern is common in ordinary programs, which test262
understates.

## Direction

The entry of a body or block also makes the cells of the lexical names its hoisted functions name, and the
declaration initializes the cell. A read before that is a ReferenceError (§9.1.1.1.6 step 2), so the cell needs an
uninitialized state. The implementation plan is written when the work starts.

## Acceptance

The program above and its block, `const` and `class` forms agree with Node, a read before the declaration throws a
ReferenceError, and a program without such a function keeps its bytes.
