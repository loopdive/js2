---
id: 9632
title: "C on the shared IR: tanhf and coshf that a loop can calculate several of at once"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: c
goal: ir-full-coverage
sprint: current
related: [9535, 9581, 8495]
---

# `tanhf` and `coshf` several at once

## Problem

`gelu_forward` and `gelu_backward` of llm.c spend their time in `tanhf` and `coshf`. Ours called the functions of
`double`, which branch, so clang could not turn the loops of a native program into vectors. `expf` already has a form
without a branch.

## Implementation Plan

- Only `src/frontend/c/library/math.ts` changes. The steps of `expf` (range, power of two, polynomial) become helpers,
  and `tanhf` and `coshf` use them, so the polynomial exists once.
- `tanhf` goes through e^2x - 1, which keeps its digits where `x` is small. The sign of a zero stays.
- Acceptance: at most one float beside the rounded result of `double`, no slower loop, equal losses of `train_gpt2.c`.

## Result

Measured 2026-12-26 on the small model of #9535, one thread, 41 steps, native programs, in ms:

| function | clang -Ofast | before | after |
| --- | ---: | ---: | ---: |
| `gelu_forward` | 336 | 406 | 58 |
| `gelu_backward` | 133 | 136 | 29 |
| best whole step | 21.6 | 30.8 | 26.4 |

Best step as Wasm in Node 24: 84.7 before, 84.0 after, which is within the noise. The losses differ from clang's by at
most 0.000001, as before.

`-Ofast` is what llm.c itself uses. The tables of #9535 compare with stricter flags, under which clang needs 31 ms.

**Tried and left out.** The sum in the loop of `softmax_forward` keeps clang from making vectors of its `expf`. Its option
`-force-ordered-reductions` brings that function from 356 to 156 ms, but `matmul_forward` from 1776 to 2293. Dividing
the loop in two, one for `expf` and one for the sum, gave 1.8 instead of 4.6 ns per value in a trial; the IR would need
a proof that the halves are independent.
