---
id: 9798
title: "IR: a number behind a condition of several operands tests each operand once"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: logical-operators
es_edition: multi
goal: ir-full-coverage
related: [8997, 9191, 8965, 8891, 8963, 9110, 9585]
depends_on: [9765]
assignee: "ttraenkler/number-loops"
origin: "Number tests that fail on main since 2026-12-25, found by repeating them after each merge."
---

# #9798 — a number behind a condition of several operands tests each operand once

## Problem

#8997 lets `if (a && b)` test each operand once, for an `if` that is a statement. Since #9191 (PR 9084) an assignment in
the arms of such an `if` is a value of the `if` itself, and the pass of #8997 did not look at an `if` with a result:

```js
if (x > 3 && x < 40) n = n + x;   // n = if (if (x > 3) x < 40 else false) n + x else n
```

The condition is made into an i32 again and tested a second time. Five tests of #8997 and one of #8965 fail on main for
this reason since 2026-12-25. They run in no check of the merge queue.

Seven more tests of 8891, 8963 and 9110 fail there although the code got better: since #9585 a call with constants alone is computed
while compiling, and the object flow now sees that a global keeps a small integer. Their programs no longer contain what
they are about.

## Implementation Plan

| Change | Where |
| --- | --- |
| An `if` that gives a number or a boolean and has a condition of several operands leaves its result in a slot, and goes the way that an `if` statement goes | `src/ir/passes/branch-on-operands.ts` |
| Not taken: a result that another `if` or a loop tests, also through the arms of further ones, which is a condition itself; results that are no number; arms that end in a jump | the same, `isSplitChoice` |
| `choiceInSlot`: an `if` with a result as a statement and a read. `joins-in-slots.ts` had the same rewriting in its own words and now uses it | `src/ir/core/statements.ts` |
| `isNumberVal`, which `slots-to-values.ts` had as a table | `src/ir/core/types.ts` |
| The programs of the seven tests get their numbers from an array, so that nothing computes them early | the three test files |

### Acceptance criteria

- The tests of 8891, 8963, 8965, 8997 and 9110 pass.
- Random programs answer as the engine does on both backends.
- No measured loop gets slower.
- Code quality: no second way to split a condition.

## Result

- The 107 tests of 8891, 8965 and 9110, the 7 of 8963 and the 12 of 8997 pass, two of them new. So do those of ten other
  files that read the IR of loops.
- 960 random programs with such conditions, jumps and exceptions answer as Node does, on both backends.

Time compared with the version without this change, 2026-12-26, Node 25.9, 262,144 random elements, median of 40 runs in
turn. A difference below 0.03 is noise.

| Loop | linear | WasmGC |
| --- | --- | --- |
| `if (x === 200 \|\| inRange(x)) n = (n + x) \| 0` | 0.85 | 0.86 |
| `if (x > 0.2 && y > 0.3 && x * x + y * y < 1) n = n + x` | 0.90 | 0.89 |
| `if (x > 0.25 && x < 0.75) n = n + x` | 0.91 | 0.90 |
| `if (inRange(a) && other(b)) … else n++` | 0.93 | 0.92 |
| `if (x > 60 && x < 190) n++` | 0.93 | 0.99 |
| `if (x > 60 && x < 190) n = (n + x) \| 0` | 0.95 | 1.02 |
| minimum, clamp | 0.99 to 1.01 | 0.98 to 1.01 |

Ten more loops have the same bytes, and so have sha256-merkle, nbody-sim and expr-eval of wasm.fyi. btree-index and
lz77-codec take the same time (1.00) and lose 10 and 3 bytes.

## Review

A fresh reader found no wrong answer in about 1,000 random and many written programs, and one real fault: the test of an
inlined predicate, `if (i > 2 && inRange(x))`, was put into a slot and tested again, which made such loops up to 8 %
slower. What the arms of a tested `if` give now counts as tested too, and these loops have the same bytes as before. Two
conditions of this kind are in the tests, which fail without the repair. The comment and this plan said "number" where a
boolean is taken too. Left as it is: the split is looked up twice for each choice, and no program was found that reaches
the check for arms that end in a jump, which `joins-in-slots.ts` has as well.
