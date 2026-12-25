---
id: 9440
title: "Land the second group of eval pull requests of the Prepared path in one merge-queue entry"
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
related: [9422, 9193, 9226, 9230, 9243, 9259, 9264, 9279, 9317, 9341, 9348]
---

# #9440: land the second group of eval pull requests of the Prepared path in one merge-queue entry

## Problem

Five pull requests stack on the ones of #9422 in three branches, which change the same rewrite of `eval` and `Function`
texts: 9076, 9244 (with 9203), 9124 and 9175.

## Implementation Plan

- Merge the four heads, unchanged, onto the branch of #9422, each in its own merge commit with its resolution.
- Where two branches serve the same case, one mechanism stays.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass on the final state.

## Result

What the merges changed beyond a plain union of both sides:

- **`with`** (9076 with 9203). A call of `eval` in a `with` body is guarded and inlined (#9259). Where the program writes a
  member named `eval`, the call stays one of a value (#9226). `isInWithBody` answers for both.
- **Functions of texts** (9244 with 9124, `function-at-script-start.ts`). A strict script keeps the text and has its evals
  written; any other function stands at the script's start. The mark of the text to answer is read after the keyword of
  every function kind, a getter or a setter, and first in a function's body.
- **Texts of a list** (9124 with 9175, `known-function-texts.ts`). Both found the texts of `rows.forEach((row) =>
  Function("return " + row.text))`. The object literals of 9124 stay; 9175 adds a list of strings and a list of
  constructors, whose call has one guarded arm for each (`guardedCall`). One limit holds for all.
- **Nested conditionals** (9124 with main's #9223). The memo of the carrier analysis (`carrier-expression.ts`) serves both,
  so main's second one in `from-ast.ts` is gone.
- **Libraries** (9124 with main's #8759, #9312). `demandedLibraries` asks for a compiled library, for absent globals and for
  a large library that no composed text may bring.
- **Dead code elision**: the texts of a further script and of a held constructor come from one helper.

- **Script vars' homes** (9124 with main's #8948): `holdsScalar` stays, the entry source is no longer asked for.
- **A function's prototype link** (9124 with #9253): its row stands with the other rows of functions
  (`native-source-function-rows.ts`), and it has no arm for typed arrays, as it only links a new ordinary object.

`eval += ""` ran into a refusal; with #9307 it runs, so its row in `tests/issue-7363-eval-a4.test.ts` compares with Node.
`Function(...v)` lowers now, so two rows of `tests/issue-7354-u-abort-bodies.test.ts` take another refusal of legalization.
One row of `tests/issue-9226-replaced-eval.test.ts` pinned an abort of what #9259 runs; it now expects Node's answer.

Tests: `tests/issue-9226-replaced-eval.test.ts`, `tests/issue-9279-listed-function-texts.test.ts` and those of the
contained pull requests.
