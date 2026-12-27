---
id: 10054
title: "Prepared path: two small integers are added, subtracted and compared as integers, and Numbers are stored faster"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9558, 8069, 9115]
---

# #10054: two small integers stay integers

## Problem

`list.map((x) => x + 1)` over 100 numbers takes 1.7 µs, `list.map((x) => x)` 1.0 µs. The difference is not the callback but
the Number it answers: with hand-made changes in the module, the integer addition is free, while the way through an f64
costs about 7 ns for each element. Two causes, both in every program:

- `__box_number` asks `i32.trunc_sat_f64_s` for the integer. An engine adds code for operands outside an i32 to it.
- #9558 keeps small integers only where a value meets a **constant**, and only for a value of unknown type. Where the
  flow proves "a Number, or `undefined` for a hole" (#9115), the read has another shape, so a proven type is slower than an
  unknown one. `a + b`, `a - b` and `a < b` of two values always go through f64s.

## Implementation Plan

- `number-bodies.ts`: `__box_number` adds 2^52 + 2^51, takes the low 32 bits and compares the bits of the integer's f64
  with the operand's. The one comparison also excludes -0, so three tests become two.
- `small-integers.ts`: a use gets an optional second operand, which must hold a small integer, too. `endOfRead` finds the end
  of every read of a Number, for the first operand and the second one. Constants and second operands share `operationAt`.
- Not taken: products (a zero may be -0, and the product may not fit) and a copy of the call dispatcher at each call site,
  which was measured first: no gain in 13 sample calls of 8 packages, and 1 to 18 % more code.

Acceptance: every row of `tests/issue-10054-small-integer-pairs.test.ts` agrees with node, no package gets measurably slower.
Code quality: one matcher of reads, one table each for comparisons and sums, no second pass.

## Result

Base main `b2c8ec6588`, 2026-12-27, 4-core cloud box, Node 25.9, WasmGC, `-O4`. Nanoseconds for one element, best of 60
rounds of 3000 calls over 100 elements:

| | before | after |
|---|--:|--:|
| `list.map((x) => x + 1)`, a list of integers | 17.1 | 12.5 |
| `sum += add(list[j])`, `add` adds 1 | 16.9 | 10.1 |
| `list.map((x) => x)` | 10.6 | 8.9 |
| `a + b` of two unknown values | 18.1 | 12.1 |
| `a - b` of two unknown values | 14.9 | 11.3 |
| `a * b` of two unknown values (the store alone) | 15.5 | 13.1 |

Sample calls of the npm corpus, both builds in one process: 121 calls take 1.013 times less on average. Consistently
better: big.js 1.07 to 1.10, is-number 1.05 to 1.27, is-glob and base64-js up to 1.08. Consistently worse: `content-type`
6 %, `mime` 2 to 5 %. The other rows below 1 did not repeat. 63 packages grow by 0.17 % together, at most 0.6 % (pako).
graphemer was not built: its optimization takes more than ten minutes, before as after.

Two reviews with fresh context found no wrong result (8 million bit patterns of the box, 53 programs against node). Fixed
from them: the arm of `undefined` must hold constants only, a needless opcode in the search, a stale comment in
`registry/imports.ts`. Not covered by a test of the generated code: a comparison and the read of a hole; their results are.
Test262 was not run locally.
