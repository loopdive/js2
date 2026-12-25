---
id: 9422
title: "Land the open eval pull requests of the Prepared path in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [8868, 8958, 8974, 9026, 9071, 9075, 9143, 9221, 9222, 9276, 9372]
---

# #9422: land the open eval pull requests of the Prepared path in one merge-queue entry

## Problem

Eight reviewed pull requests about `eval` and `Function` texts stack on each other and conflict with main. One at a time,
each landing sends the rest back for a merge.

## Implementation Plan

- Merge the head of the topmost pull request (9149), which contains 8851, 8918, 8963, 8999, 9003, 9023 and 9164, unchanged
  into one branch and resolve each conflict in its merge commit. Where both sides moved the same code, main's structure
  stays and the eval lane's change joins it.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass on the final state, and a
  before/after sample of test262 on the IR path loses no test.

## Result

What the merge changed beyond a plain union of both sides:

- **Global functions** (`src/ir/realm/global-function-values.ts`). Main splits the names a program detaches from their
  property in `unseeded` and `pinned`; the eval lane's `liveGlobalFunctionNames` leaves both out.
- **`HELD_GLOBALS`** (`src/ir/program/builtin-prototype-keys.ts`). The eval lane adds the string functions to it, and main
  has counted `parseInt` and `parseFloat` among those since #9206. These two stand in the global object's own row
  (`GLOBAL_FUNCTION_IDS`), so they stay out: twice in the realm's names, a script's `var parseInt` was refused.
- **Block functions of a script** are cells with a var binding (#9026); main's separate lowering for them
  (`annexBHost`) is gone.
- **Removed**: main's rows for three modules the eval lane deletes, and the `isolatedEvalOwners` special case they served.

Found while checking, wrong on main too: `o.__proto__ = p` did nothing in a program that names no built-in which brings
Object.prototype's own properties, because the accessor's walk (#9372) looks for the root's `__proto__`. The use now asks
the realm for it (`heldFamilies`, `src/ir/program/native-realm-requirements.ts`).

Also wrong since #9265: a Module parsed by a bare language version lost its export as the mark of a Module (`asModule`,
`src/checker/parse-user-source.ts`), so a TypeScript file's `export default` of an expression read null or threw
(`tests/issue-8974-export-default-expression.test.ts`).

Three rows of older tests pinned a refusal or an abort of what now runs; they compare with Node.

A script's `var toString` is a property of the global object's own again: the shared test for names the realm may hold also
covers what the object only inherits, which such a `var` shadows. The merge queue found it
(`built-ins/String/S15.5.1.1_A1_T9.js`); the row is in `tests/issue-9090-inherited-global-conversions.test.ts`.

Tests: `tests/issue-9422-eval-train.test.ts`.
