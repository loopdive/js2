---
id: 8938
title: "IR: the Atomics functions on BigInt arrays"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: Atomics
es_edition: ES2020
goal: ir-full-coverage
related: [8540, 8653, 8349, 8846]
assignee: "ttraenkler/claude-es2022"
origin: "Project lead, 2026-12-24: push the test262 score of ES2020 and ES2022"
---

# #8938 — Atomics on BigInt arrays

## Problem

Every Atomics function on an element of a `BigInt64Array` or `BigUint64Array` is a named abort on the Prepared path
(#8653), because its steps are Number arithmetic (#8540). 60 files under `built-ins/Atomics` are open in the IR result
of `cbb0964c`; 17 of them need a second agent (`$262.agent`).

## Implementation Plan

- The steps of the functions stay written once, over an `AtomicContent` (`dynamic-atomic-content.ts`): the conversion
  of an operand, its combination with the old value, the comparison of an element's bits and the write, once for
  Numbers and once for BigInts. The element's type selects one (`whereBigIntElement`).
- BigInts use what the realm has: ToBigInt, the arithmetic row (#8349) and the converted write (#8653), which takes the
  value modulo 2^64. No new runtime function.
- `wait` and `notify` take a `BigInt64Array` beside the `Int32Array`.
- The conversion of a Number operand is ToIntegerOrInfinity for every function; where the
  specification has ToInt32 (`wait`), the comparison takes the same bits.

### Acceptance criteria

- The open files that run on one agent which can suspend pass.
- No file of Atomics, ArrayBuffer, SharedArrayBuffer, DataView or TypedArray is lost.
- A program without a BigInt array has no BigInt steps.
- Quality: no function has a BigInt copy of its steps.

## Result (2026-12-24)

42 of the 60 pass, two of them by #8929 as well; the functions agree with node in
`tests/issue-8938-prepared-atomics-bigint.test.ts`. Open: the 17 with a second agent, and
`wait/bigint/cannot-suspend-throws.js`, whose agent may not suspend.
