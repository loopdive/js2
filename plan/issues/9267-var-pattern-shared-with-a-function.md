---
id: 9267
title: "Prepared IR path: a name a var pattern binds is not in scope of the function declarations beside it"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: var, destructuring, closures
goal: ir-full-coverage
sprint: current
related: [1058, 7354, 7928, 8115, 8135]
assignee: "ttraenkler/typescript-compile"
---
# #9267 — names of a `var` pattern used by a function declaration

## Problem

```js
function f(i) {
  var { create: make } = factory;
  function g(a) { return make(a); }
  return g(i);
}
```

On the Prepared path `g` stops: `direct call to "make" has no exact AST-site plan`, or `identifier "make" is not in
scope` for a read. A function declaration is created when `f` starts, before the pattern. A plain `var` gets its storage
then (`hoistedBodyNames`); the leaves of a pattern got it only in the head of a `for-of` and in a `with` body. For the
same reason a name could not be read before the pattern or outside its block.

The parser of TypeScript 5.9.3 binds its node factory this way: 38 of its functions stopped (main `360a414d6`,
2026-12-25).

## Implementation Plan

- `src/ir/functions/function-hoisting.ts`: `bodyVarNames` names the leaves of every `var` pattern.
- `src/ir/from-ast.ts`: `localLeafBinder` assigns the binding made at entry, where there is one, as a plain `var`
  declarator does: `matchingVarBinding` answers for a leaf too. A `let` or `const` leaf keeps its own rules.

Acceptance: the test gives Node's values; no other program changes. Code quality: the special case for two places goes,
no second list of names.

## Result

- `tests/issue-9267-var-pattern-shared-with-a-function.test.ts`: nine functions, three inputs each, same as Node; the
  functions stop on main.
- 805 of 805 programs of `scripts/prepared-byte-identity.mts` are the same as on main.
- The test files of `with` bodies, `for-of` heads and binding patterns (#4206, #7839, #7928, #7953, #8115, #8299): 136
  of 151 pass; the other 15 fail on main `89fea0ec9` too.
- Still refused by name: a pattern that binds the name of a parameter (`function f(i) { var { i } = o; }`).
