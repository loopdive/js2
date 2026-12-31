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
number for `source-dynamic-provenance.ts`, and the `+` one of values of any type for `from-ast.ts`. In the same way
`const ms = end - start; ms === undefined` is refused, a variable of type `any` that is stored as a number.

Found by `tests/issue-9569-guessed-parameters.test.ts` (four cases). Two more root tests failed on main for another
reason, and only what they expect was out of date:

| Test | Why |
| --- | --- |
| `issue-9058-typed-array-elements-at-the-site` | Since #9765 the flow knows the parameter as a `Uint8Array`, and the element is read in place, without the call that the test looks for |
| `issue-8884-text-in-js` | Since #9526 `x \| 0` of an int32 is `x` itself, one operation less |

## Implementation Plan

| Change | Where |
| --- | --- |
| A BigInt of a numeric operator that may give a number as well is not the value's own, as an undefined that stands for a missing element is not (PR 9637): who builds the operator asks for it (`mayAnswerBigInt`). So the value, or a variable that holds only such values, is a number | `givesOwnBigInt` and `holdsOwnBigInt` beside `givesUndefined` and `startsUndefined` in `src/ir/functions/found-types.ts` |
| One question for the numeric operators of a node: binary, unary and as an assignment | `isToNumericOperation` in `src/ir/analysis/operand-admissibility.ts`, beside the ones it asks |
| One list of the operands that an expression hands on, chooses between or adds up; it was written out in three places | `handedOnOperands` in `src/ir/analysis/carrier-expression.ts`, which `answeringOperands` there shares, asked by `found-types.ts`, `proven-numbers.ts` and `vector-number-uses.ts` |
| The two tests expect what the compiler does now | the 9058 test passes an array as well, so that the site stays open, and checks that a `Uint8Array` alone needs no call |
| The merge queue runs the new test for every change of the compiler, about 30 seconds, so the fault can't come back unseen | `scripts/library-guard/root-tests.txt` |

What a function answers and a parameter stay `any` where they may be a BigInt: they hold a value of any type anyway.

### Acceptance criteria

- The six cases pass, and so do the operators of the new test on both backends, also where the program holds BigInts.
- As fast as before #9554, within what two runs differ by.
- Code quality: the rule stands beside the one for undefined and has its form, no second table of operators.

## Result

`tests/issue-9946-numbers-from-values-of-any-type.test.ts`: 17 functions over four kinds of operands, the program above,
variables of the module, and BigInts that a value has of its own, against Node. Five of its eight cases fail
without the change. Another 945 small functions, 45 uses of a variable that holds such a number, answer as Node does.

Milliseconds for one call of the function, best of six, Node 25.9 on the cloud machine, 2026-12-27:

| Loop | 81f60d8f87, before #9554 | with this change |
| --- | --- | --- |
| 3,000,000 times `const d = a - b; s = s + d`, dates | 134.0 | 137.6 |
| 3,000,000 times `const d = x * y; s = s + d`, parsed JSON | 2.1 | 2.2 |
| 1,000,000 times `s = s + (a.x - b.x) * i + (a.y - b.y)`, parsed JSON | 106.6 | 108.4 |
| 1,000,000 distances of two parsed points | 105.3 | 107.8 |

Two runs of one build differ by up to 5 %, so these rows show no difference.

## Review

A fresh reader compared the first version with Node: about 150 written programs and 2,300 functions of random ones, no
wrong answer. Repaired since: it left out variables (`const ms = end - start; ms === undefined` was refused), the test
wrote `s + a - b` where it meant `s + (a - b)`, a rule for files that the flow gives up on repaired nothing, and the list
of operands stood in three places.

The same reader on the second version: 67 written functions about variables, with and without BigInts, seven programs of
two modules on both backends, and 1,000 functions of random programs. No wrong answer, and nothing refused that main
compiles. Repaired since: the new questions had the names of two others in `bigint-values.ts`, the test ran no program
with a BigInt on linear memory, and `answeringOperands` still had a list of its own.

Two faults that this leaves open, both on main before it:

- A number that a test for undefined finds behind `??` is refused where the right side may be something else:
  `(n ?? undefined) === undefined`, or `const q = n ?? v[0]; q === undefined`, for a plain number `n` too.
- `const h = (a, b) => a - b` throws a TypeError for objects whose `valueOf` gives a BigInt. A declared function does not.
