---
id: 9558
title: "Prepared path: a small integer is counted, compared and used as an index without becoming an f64"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [8069, 9296]
---

# #9558: small integers stay integers

## Problem

A dynamic Number is an i31 or a boxed f64. `pos + 1`, `ch === 95` and `text.charCodeAt(pos)` turn the i31 into an f64,
compute there and look whether the result fits an i31 again. In TypeScript's scanner that takes 44 % of the time, in V8
nothing (comparison of the machine code, 2026-12-25). Hand-made shortcuts in the module gave 15 % for scan, parse and bind,
but they also left out the test whether the program replaced `charCodeAt`.

## Implementation Plan

`small-integers.ts` (new, `src/backend/wasmgc/program/`) runs before the number regions (#8069) over the closed program. Where
a local's Number is used in one of these ways, a test for an i31 comes first and leads to the integer operation. Every other
value takes the code that was there.

| Use | Small integer |
|---|---|
| plus or minus an integer constant, then boxed | `i32.add`, then `__box_signed_i32` |
| compared with an integer constant | the `i32` comparison |
| an index (`i32.trunc_sat_f64_s`) | the i31 itself |

The read of a code unit gets two more forms, made from its own body: one answers a value, one an i32.

- `conversion`, the matcher of ToNumber, moves to `number-projection.ts`, where both passes ask it.
- Reused: `boxSignedI32`, `projectionRewriter`.

Acceptance: every row of `tests/issue-9558-small-integers.test.ts` agrees with node and nothing gets measurably slower. Code
quality: one matcher for the value, one table for the uses.

## Result

Base main `52fd9a9e85`, 2026-12-25, 4-core cloud box, Node 25.9.

`pnpm run check:speed`:

| | before | after |
|---|--:|--:|
| splay | 2.03 ms | 1.80 ms |
| Acorn on WasmGC | 26.1 ms | 25.5 ms |
| Acorn on linear memory | 25.7 ms | 25.3 ms |
| Crypto, Richards, DeltaBlue, RayTrace, Navier-Stokes | | within 1 % |

TypeScript 5.9.3 scan, parse, bind, measured on top of the open speed PRs (9336, 9356, 9362, 9363): 860 to 827 ms, median of five
processes.

What is left in the scanner: each `charCodeAt` looks the method up in the table of String.prototype, and comparisons of two
variables (`pos < end`) still go through f64.
