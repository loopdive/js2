---
id: 9575
title: "Built-ins read off a function's result that is the global object, and globalThis.globalThis"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
goal: ir-full-coverage
area: ir
language_feature: "globalThis"
task_type: bugfix
---

# #9575: Built-ins read off a function's result that is the global object, and `globalThis.globalThis`

## Problem

Two programs stop at run time on main 9190ab234 (`unmodelled:%GlobalObject%`), and with them the last two open ES2020
test262 files:

```js
var root = this;
function globalObject() { return root; }
globalObject().Promise = 5;                 // dynamic-import/returns-promise.js
globalThis.globalThis === globalThis;       // built-ins/global/global-object.js
```

The realm stores a built-in on its global object where the program spells its name beside that object (#8679). The scan knew
the names of variables that hold the object, not the functions that answer it. And a member read of `globalThis` is
answered at compile time (#9345) for the built-ins, but not for the object's own `globalThis` (#9233), which nothing stored
then either.

## Implementation Plan

- `global-names-by-key.ts`, `globalObjectTest`: a function declaration that returns an expression that may be the object
  answers it; a call of that function is such an expression. Same walk, same rule for finding a name by its binding.
- `builtin-global-binding.ts`, `unchangedGlobalMember`: the unchanged `globalThis` property is the global object.
- Code quality: no new scan and no new module.

## Limits

A method, an arrow or a function expression that answers the object is not seen, nor is a function that stands
before the variable it returns: one walk finds both, in the order of the source. A built-in below `globalThis.globalThis` (`globalThis.globalThis.Array`), or a variable of the script, stops
as before.

## Result

On main 9190ab234 with the change of #9537, 2026-12-25, IR path, standalone:

- The two files pass, and with them all 230 ES2020 files without `cross-realm` that were open on 2026-12-24.
- 445 test262 files that name `globalThis` or `fnGlobalObject`, or test the global object: none is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

Tests: `tests/issue-9575-global-object-from-a-function.test.ts`.
