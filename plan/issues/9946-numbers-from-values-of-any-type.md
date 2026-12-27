---
id: 9946
title: "A variable adds up what a numeric operator gives for dates, parsed JSON and other objects"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: arithmetic, type-inference
es_edition: multi
goal: ir-full-coverage
related: [8378, 8884, 9058, 9526, 9554, 9569, 9765]
assignee: "ttraenkler/number-loops"
origin: "Six root tests that fail on main 831b997850, which no check of the merge queue runs."
---

# #9946 — numbers from values of any type

## Problem

```js
const start = new Date(5), end = new Date(9);
let total = 0;
for (let i = 0; i < 3; i++) total = total + (end - start);
```

Since #9554 (PR 9511, on main since 2026-12-26 13:57 UTC) the function around such a sum is refused: `assignment to
"total" (f64) got dynamic`. In a user's program it throws when it is reached. It takes a plain `s = s + …` and operands
that the flow knows as objects or not at all: dates, arrays, what `JSON.parse` gives, objects with a `valueOf`.

`end - start` may be a BigInt for the flow, since an object may convert to one, so the flow finds two types and the
checker answered `any`. TypeScript's inference, which it replaced, answers `number` for a numeric operator over `any`.
The compiler relies on that and asks for a BigInt itself (`mayAnswerBigInt`, #8378). So the store into `total` was a
number for `source-dynamic-provenance.ts`, and the `+` one of values of any type for `from-ast.ts`.

Found by `tests/issue-9569-guessed-parameters.test.ts` (four cases). Two more root tests failed on main for another
reason, and only what they expect was out of date:

| Test | Why |
| --- | --- |
| `issue-9058-typed-array-elements-at-the-site` | Since #9765 the flow knows the parameter as a `Uint8Array`, and the element is read in place, without the call that the test looks for |
| `issue-8884-text-in-js` | Since #9526 `x \| 0` of an int32 is `x` itself, one operation less |

## Implementation Plan

| Change | Where |
| --- | --- |
| Where the flow finds no single type, the operators decide: a numeric one gives a number, and one that passes on a value or adds two gives one if its operands do. Also for a file the flow gave up on | `numbersByOperator` in `src/ir/functions/found-types.ts` |
| One question for the numeric operators of a node: binary, unary and as an assignment | `isToNumericOperation` in `src/ir/analysis/operand-admissibility.ts`, beside the ones it asks |
| The two tests expect what the compiler does now | the 9058 test passes an array as well, so that the site stays open |
| The merge queue runs the new test for every change of the compiler, so the fault can't come back unseen | `scripts/library-guard/root-tests.txt` |

It stays with values. A variable or a result that is one of two types to the flow is `any` as before: it holds a value
of any type on both sides, so nothing is refused, and where it is a number the guesses of #9569 find it.

### Acceptance criteria

- The six cases pass, and so do the operators of the new test on both backends, also where the program holds BigInts.
- No slower than before #9554.
- Code quality: one place knows the rule, no second table of operators.

## Result

`tests/issue-9946-numbers-from-values-of-any-type.test.ts`: ten expressions over four kinds of operands on both
backends, against Node.

Milliseconds for one call of the function, best of six, Node 25.9 on the cloud machine, 2026-12-27:

| Loop | 81f60d8f87, before #9554 | with this change |
| --- | --- | --- |
| 3,000,000 times `const d = a - b; s = s + d`, dates | 134.0 | 130.9 |
| 3,000,000 times `const d = x * y; s = s + d`, parsed JSON | 2.1 | 2.1 |
| 1,000,000 times `s = s + (a.x - b.x) * i + (a.y - b.y)`, parsed JSON | 106.6 | 105.9 |
| 1,000,000 distances of two parsed points | 105.3 | 106.7 |
