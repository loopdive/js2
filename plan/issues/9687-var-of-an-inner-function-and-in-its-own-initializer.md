---
id: 9687
title: "A var that its own initializer reads, and a var of an inner function named like a captured variable"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [6992, 8489, 9260, 9666]
---

# #9687: A var that its own initializer reads, and a var of an inner function named like a captured variable

## Problem

Two refusals of the IR path in common JavaScript (main db3be36d20); the program throws where it reaches the function:

1. `function g(out) { var s = s || []; … }`: "identifier "s" is not in scope". 15 modules of ajv have such a line.
   `hoistedBodyNames` binds a `var` at the function's entry if code before its declaration reads it. Its own initializer
   did not count as such code.
2. `let x = 3; const f = () => x; const g = () => { const p = function () { var x = 1; }; };`: "closure mutable capture "x"
   has no cell in scope". `writtenOutside` took the `var x` of the inner function for a second declaration, and so for a
   write, of the outer `x`. The capture then asked for a cell that the binding does not have. This is the shape of the
   UMD wrapper of acorn (`exports`) and esquery, which could not be loaded with `require`.

## Implementation Plan

- `src/ir/functions/function-hoisting.ts` (`outside`): a reference in the initializer runs before the binding.
- `src/ir/bindings/const-binding-writes.ts` (`writtenOutside`): only declarations of the scope's own function count.
- Code quality: both use predicates that exist (`isDescendantOf`, `opensVarScope`); no new mechanism.
- Acceptance: `tests/issue-9687.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

The cases of the test answer as in Node, and `require("acorn")` parses.

Still refused, and rare: a name that is read inside its own pattern (`var { a = a === undefined ? 5 : 0 } = {}`).
