---
id: 11092
title: "`let x; x = 1;` at the top level of a script does not compile"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
sprint: Backlog
related: [10144, 9554, 7831]
---

# #11092 — a top-level `let` without a value

## Problem

Measured on main d2e2cfad18, 2027-01-02, for linear memory and WebAssembly GC:

```js
let x;
x = 1;
```

`js2: not supported yet: ir/from-ast: Phase 1 requires an initializer for 'x' in <module-init>`. The same happens with a
boolean, with `let a, b;` and where only functions read the variable. test262 has it in
`staging/sm/strict/8.7.2-01.js`, one of the last tests that fail with WebAssembly GC.

The object flow (`foundTypes`, #9554) finds that each read of `x` gets a number, so `x` gets a global for numbers.
`lowerUninitializedVar` only knew how to start one that holds the dynamic value. Where a read may find `undefined`, the
flow says so and the global is the dynamic one: such programs were fine.

## Implementation Plan

- `lowerUninitializedVar` in `src/ir/from-ast.ts` keeps its one arm for a top-level `let`. For a global of numbers or
  booleans it stores nothing, because no read finds the value, as with the locals of #10144. It only ends the temporal
  dead zone, with `endTdz`, which exists. A dynamic global gets `undefined` as before.
- The function reads the kind of the declaration list with `declarationListKind` and the place with
  `isTopLevelStatementDeclaration`, which exist, and loses its parameter `isConst`.
- No second home, no widening: the variable keeps its typed global.

## Acceptance criteria

- `tests/issue-11092-top-level-let-without-value.test.ts` compares with Node: numbers, booleans, reads before and after the
  first store, in functions, before the declaration.
- `staging/sm/strict/8.7.2-01.js` passes, sloppy and strict.
- Programs that compiled before keep their bytes: the arm changes only where the compiler gave up.
- Quality: no new module, no second arm for lexical bindings.

## Result

Measured 2027-01-02 on d2e2cfad18 with this change: the test262 test compiles as a native program and ends normally in
both modes, and the new tests agree with Node. Four programs that compiled before (a read before the store, a store in a
function, a read before the declaration) give the same linear modules, compared by SHA-256. A review with fresh context ran
21 more programs against Node without a difference; its proposal to end the dead zone without a store is in this version.
