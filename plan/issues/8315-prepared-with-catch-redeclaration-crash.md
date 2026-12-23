---
id: 8315
title: "Prepared function code crashes the compiler on a catch redeclaration inside a with body"
status: backlog
created: 2026-12-21
updated: 2026-12-21
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [8299, 8135]
---

# Prepared function code crashes on a catch redeclaration inside `with`

Found by the review of PR #8377 ([#8299](./8299-catch-var-redeclaration.md)). It
predates that change.

On the Prepared path (`TEST262_COMPILER_PATH=ir`), a function whose `with` body
holds a `catch (x) { var x = … }` crashes the compiler instead of refusing:

```js
function f() {
  var o = { x: 0 };
  with (o) {
    try { throw 1; } catch (x) { var x = 2; if (x !== 2) throw 1; }
  }
  if (o.x !== 0) throw 3;
  return x;
}
if (f() !== undefined) throw 2;
```

Node runs it without throwing. The Prepared compile throws
`Cannot read properties of undefined (reading 'inRecord')` on main 9b847c5af6
and e0e2d9636d, and on PR #8377 before and after its review fix (2026-12-21,
probes through `runPreparedScript`).

## Expected

Either lower it (the write in the catch block goes to the catch parameter,
B.3.5, and the function's `x` stays `undefined`, since the `with` record's
`x` is shadowed by the parameter), or refuse the function by name. A compiler
crash is neither.

## Implementation Plan

Not planned yet. First step: find the `inRecord` read that sees `undefined`
(the `with` object-environment lookup, `src/ir/lowering/object-environment.ts`,
reached from the catch scope) and measure how many Test262 files hit it.
