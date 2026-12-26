---
id: 8495
title: "Run proven loops over number arrays two numbers at a time on linear memory"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-25
completed: 2026-12-25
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
depends_on: [8456]
related: [8493, 3760, 8485]
origin: "Project lead, 2026-12-22: SIMD on the linear backend, number loops from the IR with f64x2"
loc-budget-allow:
  # 2026-12-25: one documented public option with its pass-through and one line of a cache key, one documented input
  # field, and the names of five operators. `verify.ts` gave its operator tables to a module of their own.
  - src/index.ts
  - src/package-linker.ts
  - src/ir/prepared-program/program-source.ts
  - src/ir/core/nodes.ts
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

## Implementation Plan

Written 2026-12-25 on main 954f8c6c3a. The first plan (2026-12-22) paired the copies `unroll-and-jam.ts` makes. Measured by
hand-edited Wasm on the same day, that would have fixed 128 bits too early: clang makes a matrix product of 200 × 200 run
in 1.37 ms (AVX2) or 0.94 ms (AVX-512) from the plain loop, and in 2.04 ms from Wasm that already has `f64x2`. So the
proof and the choice of the width are two modules.

1. **The proof names no machine.** `src/ir/analysis/side-by-side-loop.ts` answers whether as many neighbouring iterations
   of a loop as a vector has lanes may run side by side. It shares `src/ir/analysis/element-dependence.ts` with
   `loop-dependence.ts`, from which that code moves.
2. **A late pass picks the width.** `src/ir/passes/widen-loops.ts` puts a loop over full groups in front of the old one.
   What it knows about a machine is one value of type `Lanes` (element, count, operators, splat). `f32x4` needs a second
   one, its operators in `nodes.ts` and its element type in the verifier; the proof and the rewriting stay. It shares `src/ir/passes/iteration-groups.ts` with `unroll-and-jam.ts`.
3. **Who picks it is an option.** `CompileOptions.laneWidth`: 128, or `"open"` for a compiler behind this one.
   `js2 --native` passes `"open"`. The pass runs for linear memory only: WasmGC cannot load a `v128` from an `f64` array.
4. **Emission.** The IR gets `f64x2.add|sub|mul|div` and `f64x2.splat`; `vec.get` and `vec.set` take a `v128` for an
   array of `f64`. Neutral code gets `sequence.get_lanes` and `sequence.set_lanes`, linear memory `v128.load` and
   `v128.store`.

What a loop may do: count by one from a constant to a constant or to an array's length; read and store elements that are
proven to exist, at an index that grows by one with the counter; add, subtract, multiply and divide. Sums, tests, calls,
the counter as a number and any other step leave it as it is.

### Acceptance

- Bit for bit the results of JavaScript, NaN and -0 included; sums keep their order.
- Matrices of 200 × 200 measured against main in turns; nothing slower; WasmGC and the native route unchanged.
- Code quality: no copy of the dependence test or of the iteration copies; each new module has one concern.

## Result

2026-12-25, `wasm-opt -O3`, V8 of Node 22.24, one core of a Xeon at 2.3 GHz, best of 40 runs in turns, ms. "Before" is
`laneWidth: "open"`, which gives the same bytes as main 954f8c6c3a:

| Program | JavaScript | before | now |
|---|---|---|---|
| product of two 200 × 200 matrices | 10.4 | 6.3 | 3.9 |
| 100 × `f[i] = f[i] * 0.99 + 1` over 40,000 numbers | 3.2 | 2.1 | 1.2 |
| 1,000 × the same up to `c.length`, 1,000 numbers | 1.5 | 0.50 | 0.29 |
| 20,000 arrays of three numbers | 0.7 | 0.19 | 0.19 |
| sorting 10,000 numbers | 0.52 | 0.52 | 0.52 |

- Same bytes as main for WasmGC and for `laneWidth: "open"`: the three suites of `benchmarks/suites`, two playground
  benchmarks, Navier-Stokes, Crypto and Raytrace. Of these programs only `arrays.ts` has a loop that is widened, the
  copy at the end of a sort. The gain is for number code like the table above, not for ordinary programs.
- `unroll-and-jam.ts` asks the same dependence test and gains from two changes to it. `new Float64Array(n)` counts as an
  array of its own, as an array literal does. And `countedLoopOf` had lost the bound `i < c.length`: `narrowIntegers` now writes the length as an i32 itself. Both passes
  see such loops again.
- The independent review found one wrong answer: a call in the update or the condition of a loop ran once per group. What
  the two may contain is now a list in `onlyCounts`, without reads of elements, which the body may store.

Not covered yet, in the order of what it would bring:

- arrays declared at the top level of a module, which are number buffers (`buffer.get`, `buffer.set`),
- a bound that is a variable, or a loop over several parameters: that their lengths suffice needs a check before the loop,
- `Float32Array` with `f32x4`, which also needs a NaN check for four numbers at once.
