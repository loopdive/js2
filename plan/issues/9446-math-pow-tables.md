---
id: 9446
title: "Math.pow from tables: Arm's optimized-routines algorithm, 2.6 times as fast"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: m
es_edition: ES5
assignee: ttraenkler/claude
related: [7665, 7896]
---

# #9446: `Math.pow` and `**` from tables

## Problem

`Math.pow` took 54 ns per call on WasmGC and linear memory, V8 14.1 (Node 25) 13.6 ns, native Rust 12 ns (100,000
calls, best run, 2026-12-25, x64 cloud box). The body is the fdlibm algorithm of V8's `ieee754.cc`
([#7665](7665-math-pow.md)). It has long chains of dependent divisions and polynomials. Raytrace calls it for every
highlight.

It was also not close to what a current Node answers: near 1 it differed from Node 25 in 2 % of the pairs, by more than
1 ulp in 57 of 500,000.

## Implementation Plan

- **Algorithm.** `pow` of Arm's optimized-routines v24.05 (`math/pow.c`, MIT or Apache-2.0 WITH LLVM-exception, the
  licence of js2). Two tables of 128 rows replace the divisions.
- **Where it lives.** The body stays one dialect source (`src/stdlib/math/pow.ts`), the constants go in
  `pow-table.ts`, the steps on bits are physical leaves in `src/wasm/physical/pow-steps.ts`. Indices and exponents stay
  integers there: a first version that made them numbers was hardly faster than the old body (49 to 51 ns).
- **Reused.** The module state of the trigonometric reduction ([#7896](7896-math-trig.md)). It was written for one user,
  so it becomes general: the accessor helper is `src/stdlib/math/storage.ts`, the trigonometric
  data moves from `scratch.ts` to `trig-storage.ts`, `src/wasm/physical/trig-storage.ts` becomes `math-storage.ts`, a leaf names the
  globals it uses, and a module holds only those.
- **Removed.** The old body; six repeated accessor literals, now one `storageAccessor`; the special case for the
  trigonometric storage in both pipelines.
- **Acceptance.** At most 1 ulp from Node, same sign, zero and NaN; both backends agree; programs without `pow`
  unchanged byte for byte; no program slower.

## The reference changes

The ruling on #7566 took V8's own `pow` of `ieee754.cc` as the reference, and "same kind and at most 1 ulp" where a
newer Node uses another one. The new body no longer gives the bits of `ieee754.cc`; the second half of the ruling now
holds for every Node version. `tests/math-library.test.ts` already checks exactly that rule.

## Result

| Measured 2026-12-25, Node 25 | before | after |
| --- | --- | --- |
| one call, WasmGC | 54 ns | 20.8 ns |
| one call, linear memory | 54 ns | 19.4 ns |
| Octane raytrace, WasmGC | 0.664 ms | 0.590 ms |
| Octane raytrace, linear memory | 0.675 ms | 0.618 ms |

- Accuracy against Node 25, nine classes of 500,000 pairs each, both backends: never more than 1 ulp, no difference in
  sign, zero or NaN. Different by 1 ulp: 0.02 to 0.08 % of ordinary pairs (before: 2 to 10 %), 0.13 % of integers
  (before: 8.5 %), 0.92 % of subnormal results (before: 1.03 %).
- A subnormal result is rounded twice, by `__f64_scale`. The original avoids that with a separate path.
- **Size.** A program that uses `pow` grows by about 5 KB (2.1 to 7.4 KB for one call), the two tables.
- Programs without `Math`, and with `sin`, `tan` and `log`, are byte-identical on both backends.
- Exponents 0, 1, -1 and 0.5 are answered before anything else (3 to 4 ns).

## Review

An adversarial review with fresh context (2026-12-25) found no wrong result: all table constants match the C sources,
7.5 million pairs at the edges stay within 1 ulp, both backends are identical. It found that `Math.pow(x, 0)` had become
seven times slower (fixed: 3 ns as before), that the general accessor shared a file with the trigonometric data (split),
one deviation from `pow.c` that was not written down (now in the header) and four outdated comments (fixed).
