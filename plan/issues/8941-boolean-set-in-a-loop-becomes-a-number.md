---
id: 8941
title: "A boolean variable whose values are all comparisons becomes a number"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: variables
goal: ir-full-coverage
sprint: current
related: [3741, 1930, 8933, 8934]
---

# #8941 — a boolean variable whose values are all comparisons becomes a number

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). On the Prepared path, on WasmGC and linear memory:

```js
function f(a) {
  let c = a > 1;
  if (a > 2) c = a > 5;
  return JSON.stringify({ c });
}
f(9); // Node: {"c":true}, js2: {"c":1}
```

| What the function does with `c` afterwards | JavaScript | js2 |
| --- | --- | --- |
| `JSON.stringify({ c })` | `{"c":true}` | `{"c":1}` |
| `[c][0] === true` | true | false |
| `c === true` | true | false |
| `typeof c + c` | booleantrue | run-time abort: `'+' operand f64 has no ToString` |
| `return c` | true | the compiler throws `PreparedIrProgramInvariantError` |

It takes a `let` whose first value and later values are all comparisons, with or without a loop. `let c = false` first, a property, an array
element and a module variable are right.

## Cause

`isCanonI32Lowerable` (`src/ir/analysis/i32-slots.ts`) answers true for `<`, `<=`, `>` and `>=`, because their result is an i32 0
or 1. `planI32Slots` takes that as "an exact int32 number" and gives the variable an int32 slot, which every read turns into
an f64. The type boolean is lost.

Checked: with that line answering false, all seven programs that were tried then are right. The cost for other callers was not measured.

## Implementation Plan

- `planI32Slots` must not plan a slot for a variable that holds a comparison. The question "is this value an i32 on the machine" and the
  question "is this value an int32 number" are different; the slot plan needs the second.
- Look at the other callers of `isCanonI32Lowerable` in `src/ir/from-ast.ts` and `src/ir/arrays/`: those that compare or store the
  value as a number need the second question too. If all do, remove the arm for comparisons.
- Once such a variable is a boolean, `x + c` and `s += c` meet a boolean beside a number. The other arithmetic operators read
  it with ToNumber (`booleanReadAsNumber`, `src/ir/analysis/operand-admissibility.ts`); `+` has to do the same. Extend
  that predicate and the two that ask it, no new arm in `from-ast.ts`.

## Acceptance criteria

1. Every row of the table answers as Node does, on both backends.
2. The bytes of the number loops of `tests/issue-8891-integer-words.test.ts` do not change.
3. Code quality: `+` with a boolean is an answer of the existing predicates, not an arm of its own in `from-ast.ts`, which
   does not grow; the two questions about an i32 have one function each, and nothing is written twice.

## Result (2026-12-24)

- `isCanonI32Lowerable` answers for int32 numbers only. A comparison is none, so a variable that takes one gets no int32
  slot and keeps its type.
- `isWrapI32Term`, the question "does from-ast lower ToInt32 of this term to an i32", accepts a comparison too.
  `isWrapI32Lowerable` and `isFusedI32Operand` both ask it for each term, so `((a < b) + (c < d)) | 0` still is one i32
  addition.
- `+` and `+=` read a boolean beside a number, `null`, `undefined` or another boolean with ToNumber, as `-` already did.
  Before, `s += c` and `s = s + c` with a boolean `c` did not compile, nor did `s + (c as unknown as number)`. A boolean
  that may be a missing element of an array stays refused for both: `undefined` adds NaN, not 0.
- A `+` whose operand is cast to `any` is judged by the operand itself, `((a < b) as any) + 5`. The selector does so too, and
  without this from-ast withdrew what the selector had claimed, also for `(n as any) + 5` with a number on main.
- TypeScript types `c + 5` with a boolean `c` as `any`, so a variable that starts with such a sum is no proven number.
  `lowerVariableDeclaration` keeps it as a dynamic value, as before (`unprovenNumberLocal`), instead of refusing it.
- `forwardBoxedNumbers` takes the ToNumber of a boxed boolean from the boolean itself. Where the types of a sum are not
  known up front (an element of a typed array may be missing), the boolean went through a box in each pass.

Random programs (8 functions each, sums of booleans, numbers, `null` and `undefined` in loops, both backends, seeds 1 to 3),
against Node: 470 of 480 answers are right and 10 do not compile. On main `93444e9a1` 262 are right, 8 wrong and 210 do
not compile. The 10 are sums of three terms that the type checker calls `any`; main refuses them as well. With such sums in
variables of their own (seeds 4 and 5) all 192 answers are right; on main 116 are right, 2 wrong and 74 do not compile.

Time of a million passes of `h = (A[i & 15] + h + c) >>> 0; c = i > 500` in a cloud container, best of 30:

| `c` | main, WasmGC | now, WasmGC | main, linear | now, linear |
| --- | --- | --- | --- | --- |
| `let c = false` before the loop | 5.3 ms | 0.8 ms | 7.1 ms | 0.7 ms |
| `const c` in the loop | 5.3 ms | 0.8 ms | 5.6 ms | 0.7 ms |
| `let c = 1 > 2` before the loop (was a number by this bug) | 0.8 ms | 0.8 ms | 0.6 ms | 0.6 ms |

Not changed, or refused now:

- `INT32_RESULT_OPERATORS` in `i32-coerced-locals.ts` still lists the comparisons, because the direct path keeps booleans in
  i32 locals. `planI32Slots` asks `isCanonI32Lowerable` as well, except for a copy: `d = c as any` into a number variable
  still stores 0 or 1, as on main.
- `d = (a < b) as unknown as number` into a number variable no longer compiles, as `const d: number = (a < b) as any` never
  did. Main stored the number 1. The cast is wrong, since `d` is `true` in JavaScript. The same holds for such a cast of a
  variable that is an argument, `f(c as unknown as number)`.
- `s -= a[5]` with an array of booleans is 0 instead of NaN on the ordinary path, as on main.
- `s += c && 5` is refused, as main refuses it for nearly every `c`. Main took it only where all values of `c` are
  comparisons, through this bug.

## Tests

`tests/issue-8941-comparison-in-a-variable.test.ts` compares 18 uses of such a variable with JavaScript on both
backends: the five of the table, sums with each kind of value, `+=` and `-=`, bits, a copy into another variable, a number
that a loop computes from it, and an array that a loop fills. A second list of 14 sums adds booleans to numbers, `null`,
`undefined`, casts and elements that may be missing, on the ordinary path as well. It also covers TypeScript's cast to a number and pins that
the sums whose bits are taken are i32 additions without a box. `tests/issue-8010-prepared-number-forwarding.test.ts` pins
the boolean box. The view of a program's types (`tests/fixtures/type-view/report.*`) now shows that four more types follow
from the file itself: with TypeScript's types erased, `const size = width * height` was refused before.
