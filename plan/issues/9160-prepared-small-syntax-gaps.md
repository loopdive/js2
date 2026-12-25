---
id: 9160
title: "Prepared path: unbound names in shorthand properties, `debugger`, and `typeof` of a function written in place"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7354, 8403]
---

# #9160 — Small syntax gaps on the Prepared path

## Problem

Three small gaps made four ES2015 files fail on the Prepared path (census of main 1684a0b17, 2026-12-24):

- `({ missing })` with a name nothing declares: "identifier is not in scope" instead of a ReferenceError
  (`expressions/object/not-defined.js`, `prop-def-id-get-error.js`).
- `debugger` refused as an unsupported statement (`statements/debugger/statement.js`).
- `typeof (() => {})` refused, since a closure's type had no tag (`expressions/arrow-function/prototype-rules.js`).

## Implementation Plan

- `realm/builtin-global-binding.ts`, `hasBinding`: ask `identifierValueSymbol`, as the rest of the file does.
  `getSymbolAtLocation` answers a shorthand name with the property's own symbol, so the name looked bound.
- `shared/inert-statement.ts`: `isInertStatement` is one predicate for the statements that run nothing. Both places in
  `from-ast.ts` that asked for an empty statement ask it, and so does `runsNothing` in `analysis/first-evaluation.ts`.
- `staticTypeOfFor`: a closure is a `"function"`. It moves from `from-ast.ts` to `bindings/global-typeof.ts`, which holds the
  other `typeof` tags known at compile time.

Acceptance criteria: the four files pass and none is lost; no second test for "runs nothing" in `from-ast.ts`.

## Result

Measured on 2026-12-24 (IR path, standalone) over the 44 files of `expressions/object`, `typeof`, `arrow-function`,
`assignment/dstr`, `Function`, `const`, `let` and `with` that hold one of the three forms: 43 pass. The other,
`expressions/typeof/syntax.js`, fails on main too (it needs `eval`). The four files of the problem pass. The 805 programs
of `scripts/prepared-byte-identity.mts` are byte-identical to main 1684a0b17. `tests/issue-9160-small-syntax-gaps.test.ts`
compares each form with node.
