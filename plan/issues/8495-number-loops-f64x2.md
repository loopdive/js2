---
id: 8495
title: "Run proven loops over number arrays two numbers at a time on linear memory"
status: blocked
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: ir-full-coverage
parent: 8379
# Also 8369, 8382 and 8394: their files are not on main yet (PRs 8461, 8463, 8464).
depends_on: [8456]
related: [8493, 3760, 8485]
origin: "Project lead, 2026-12-22: SIMD on the linear backend, number loops from the IR with f64x2"
---

# #8495 — Run proven loops over number arrays two numbers at a time

## Problem

Measured by the project lead with hand-written Wasm, a product of two 50 × 50 matrices, times as fast as JavaScript in V8:

| Form | × V8 |
|---|---|
| the code of today | 1.54 |
| the inner loop unrolled four times | 1.61 |
| four columns at once, no SIMD | 2.33 |
| four columns with SIMD, from a GC array of `f64` | 2.48 |
| four columns with SIMD, from a GC array of `v128` | 3.40 |
| four columns with SIMD, from linear memory | 5.87 |

Unrolling alone does not pay. SIMD pays most in linear memory.

## What it waits for

- **Number arrays as sequences of `f64`.** On main an array is a table of properties. #8369 (PR 8461) lays an array out
  as a sequence of `f64` where every use is proven. On linear memory its elements then lie next to each other, aligned to
  8 bytes, not 16.
- **The proof.** #8394 (PR 8464, on top of 8463 and 8461) proves in `src/ir/analysis/loop-dependence.ts` that four
  iterations of an outer loop may run side by side. No sum is added up in another order.

## Implementation Plan

1. After #8369 and #8394 are on main: compile `matrix-multiply`, `sieve` and `reduce` for linear memory and record what
   the loops look like after `unroll-and-jam.ts`, and which checks are left in them.
2. The unrolled body holds four copies of one operation. A neutral operation for two numbers side by side
   (`numbers.pair`: load, store, add, subtract, multiply, divide, spread) takes two copies each. It is chosen in the pass
   that unrolls, because only there it is known which copies belong together.
3. WasmGC gets the two scalar operations each stands for. Linear memory gets `f64x2`. The pair is a value of the neutral
   layer that lives within one function; `carrier` in `declared-types.ts` keeps refusing it in fields and signatures.
4. Where the proof needs a condition only the run knows (two arrays that may be the same), one check before the loop picks
   the fast or the general form.

Decided with the owner of the proof (session "Abhängigkeitsanalyse in IR") before code: the form of the operation of step 2.

### Acceptance

- Bit for bit the results of JavaScript, NaN and -0 included; sums keep their order.
- `matrix-multiply` on linear memory measured before and after in turns; no benchmark slower; WasmGC not slower and not
  larger.
