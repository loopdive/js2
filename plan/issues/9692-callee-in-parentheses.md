---
id: 9692
title: "A callee in parentheses, (ops[key])(x), is called with its receiver"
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
area: checker
goal: npm-library-support
related: [8722, 9200, 9687]
---

# #9692: A callee in parentheses, (ops[key])(x), is called with its receiver

## Problem

`(ops[key])(x)`, `(ops.a)(x)` and `(f)(x)` throw where they are reached: "only direct calls supported in Phase 2" (main
f626c0e4bc). JavaScript with JSDoc casts is full of them, because a cast needs the parentheses:
`/** @type {F} */ (operations[node.type])(node)` in `@eslint-community/eslint-utils`, which most rules of eslint use.
The same call with a TypeScript cast, `(ops.a as F)(x)`, works.

## Implementation Plan

A Reference in parentheses stays one (§13.3.6.1), so `(a.b)(x)` is `a.b(x)`. About 40 places of `src/ir` ask for the kind
of a callee; none of them should have to know. The parse of a user source (`src/checker/parse-user-source.ts`) already
gives trees a simpler form with the text and the positions kept. It takes these parentheses off as well, in a new file
of its own, `src/checker/parenthesized-callees.ts`.

- Names and member accesses only. `(a?.b)(x)` keeps its parentheses, because the chain ends there.
- Acceptance: `tests/issue-9692.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical where
  they hold no such call.
- Code quality: one step in the parse instead of a case in each reader.

## Result

The cases of the test answer as in Node. A file that has no `)` in front of `(`, a comment, `?.` or `<` is
not walked: the budget of `scripts/check-harness-compile-budget.ts` stays where main has it (266,122 of 266,744).
