---
id: 8997
title: "A condition of && or || makes a value and tests it again"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: logical-operators
goal: ir-full-coverage
sprint: current
related: [8851, 8891, 8941]
---

# #8997 — a condition of `&&` or `||` makes a value and tests it again

## Problem

`a && b` is a value in the IR: `if a then b else a`. A condition of two operands therefore tests `a`, makes an i32 out of
both arms and tests that. V8 does not undo this, so the second test costs a branch and a register in every pass of a loop
like the search in a B-tree node:

```js
while (idx < count && NODE_KEY[base + idx] < key) idx++;
```

Time compared with V8 running the same JavaScript, linear memory, on main `6d5c829af` (cloud container, the versions run
in turn, median of the ratios of 40 rounds):

| Program (wasm.fyi) | main |
| --- | --- |
| btree-index | 2.46 |
| lz77-codec | 1.12 |

## Implementation Plan

- A new pass `src/ir/passes/branch-on-operands.ts`, the last one of `optimizePreparedIrProgramIr`: it takes an `if.stmt` whose
  condition is made right before it by an `if` with an arm whose value is known, and tests the operand of that `if`
  instead. It asks itself again for what is left, so `(a && b) || c` needs no case of its own.
- The arm that both ways lead to is written twice only when it is empty or a jump. Otherwise it stands once, behind a labeled
  block that the other arm leaves. So the code cannot grow with the number of operands.
- The condition of a `for` or `while` loop moves into the body as an `if` that leaves the loop, and goes through the same
  function. It has to be the last pass: growing arrays and unrolling read the condition of a loop.
- Not taken: the condition of a `do` loop, which `continue` reaches from anywhere, async functions, the conditions at the
  end of a block, whose successors the lowering writes twice, a negated `!(a && b)`, and a value that other instructions
  separate from its test. Moving that one past a `break` or a call that throws is wrong, and none of the programs has one.
- `batchStringConcat` has the only complete count of the uses of a value. It moves to `src/ir/analysis/function-uses.ts`, and
  both passes ask there.

## Acceptance criteria

1. The conditions of two and more operands in the tests make no value.
2. Random programs with such conditions, jumps and side effects answer as Node does, on both backends.
3. btree-index and lz77-codec get faster, and none of the other four slower.
4. Code quality: one pass, `&&` and `||`, `if` and loops go through one function; no other pass or backend changes.

## Result (2026-12-24)

| Program (wasm.fyi) | before | now | Module before | now |
| --- | --- | --- | --- | --- |
| btree-index | 2.56 | 2.41 | 83,689 B | 83,672 B |
| lz77-codec | 1.32 | 1.18 | 30,973 B | 30,943 B |
| sha256-merkle | 0.84 | 0.85 | 4,732 B | 4,732 B |
| raytracer | 0.70 | 0.70 | 4,324 B | 4,313 B |
| nbody-sim | 1.04 | 1.04 | 65,694 B | 65,694 B |
| expr-eval | 20.5 | 20.4 | 77,098 B | 77,061 B |

Measured as above, both versions from the same checkout, with and without the pass. A difference below 0.03 is noise. The
table under "Problem" is an earlier run on the same machine: the ratios of one run compare with each other, not with those
of another.

Random programs with such conditions, side effects, exceptions, jumps and `try`: 2,000 functions, each on both backends,
all answers as in Node. A condition of 700 operands takes 3.7 s to compile instead of 1.6 s.

## Tests

`tests/issue-8997-branch-on-operands.test.ts`: eight conditions whose IR makes no value, and 22 programs against the JS
engine on both backends, with side effects and exceptions in the operands, `continue`, `break` out of loops, blocks and a
`switch`, a `return` and `do` loops. Ten changes to the pass, one per check in it, each make a test fail; only the check for a
loop without a label has no program that needs it, since the loops without one have a condition of one operand.
