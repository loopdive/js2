---
id: 7507
title: "The call planner statically resolves a function that `with` or direct `eval` may write"
status: done
created: 2026-11-26
updated: 2026-11-26
completed: 2026-11-26
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: core-semantics
sprint: current
related: [7455, 7457]
---

# #7507 — the planner resolves a function that `with` or direct `eval` may write

## Problem

Found by review RV7457 (2026-11-26). It is the same on main.

```js
function f() { return 1; }
with ({}) { f = function () { return 2; }; }
f(); // JS: 2. Wasm: 1. The planner called the original funcIdx.
```

Inside `with`, the checker binds no symbol to `f`, so neither the planner's old write scanner nor the
binding-write index (#7455/#7457) sees the write. `resolveTopLevelFunctionValue` therefore resolves `f()` to
the function's cached funcref. A direct `eval("f = …")` writes it unseen in the same way.

## Fix

`targetForSymbol` in `src/ir/imported-functions.ts` refuses a target whose declaring file has a `with` or a
direct `eval` (`hasDynamicScope`). PR 1 already gives `preparedBindingRewritten` the same rule for a name with no
checker symbol. It landed in PR 3 of the #7455 series.

## Acceptance criteria

- The `with` and direct-`eval` cases are pinned in `tests/issue-7457-planner-write-forms.test.ts`. Both fail
  without the fix.
- Every changed output in the equivalence corpus and the shared 411-row sample comes from a file with `with` or
  direct `eval`, and is listed in the PR body.
