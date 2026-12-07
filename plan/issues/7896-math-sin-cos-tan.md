---
id: 7896
title: "Math library slice 3: Math.sin, cos, tan from V8's own algorithms (rem_pio2 storage design)"
status: blocked
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: l
es_edition: ES5
assignee: ttraenkler/T-main-red
related: [7566, 7895, 7897, 7666, 7674]
---

# #7896 — `Math.sin`, `cos`, `tan` in the math library

Blocked on one decision: #7566 open question 2, how `__ieee754_rem_pio2` returns its two doubles and where
`__kernel_rem_pio2` keeps its arrays. This file states the options, the measurements and a recommendation.

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`), 14 ES5 test262 files fail to compile with `intrinsic math.<m> needs
callable provider materialization`: `cos` 5, `tan` 5, `sin` 4 (main 3208f6d9, 2026-12-06, census with the real
harness; each file's only error). Cause, as for #7895: the three bodies are still the series formulas of
`LEGACY_CORE_FUNCTIONS` (`src/stdlib/math.ts`), so #7666's exact-only leaf admission refuses them. They are also wrong
by magnitude for large arguments: `sin(1e22)` returns -9.4e58 (#7566 Finding 2).

## What the reference needs

V8's `src/base/ieee754.cc` (fdlibm `s_sin.c`, `s_cos.c`, `s_tan.c`, `k_sin.c`, `k_cos.c`, `k_tan.c`, `e_rem_pio2.c`,
`k_rem_pio2.c`):

- `sin`/`cos`/`tan(x)`: for |x| ≤ π/4 call the kernel directly; otherwise `n = __ieee754_rem_pio2(x, y)` and call
  the kernel on `y[0] + y[1]`, choosing by `n & 3`.
- `__ieee754_rem_pio2(x, y)` returns the quadrant `n` and **two doubles** `y[0]`, `y[1]` (the reduced argument as a
  head and tail). For |x| < 2^20·π/2 ≈ 1.6e6 this is three-stage Cody–Waite arithmetic: no storage beyond the two
  results. Above that it calls the kernel.
- `__kernel_rem_pio2(x, y, e0, nx, prec)` (Payne–Hanek) splits x into 24-bit pieces `tx[3]` and works on four arrays
  of up to 20 entries (`iq`, `f`, `fq`, `q`), indexed by loop variables, plus the 66-entry table `ipio2` of 24-bit
  digits of 2/π.
- `__kernel_sin/cos/tan(x, y, k)`: polynomials over `(x, y)`; no storage.

The dialect (`src/stdlib/math/index.ts`) has pure `(f64 × arity) → f64` functions only: no arrays, no multiple
results. The Prepared path admits exactly such leaves (`planF64Leaves`, results fixed to `[F64]`).

Not a concern, measured 2026-12-07: node 25.9.0 (CI) and node 22.23.5 return bit-identical `sin`, `cos`, `tan` on
300,000 arguments from 1.6e6 to 1.8e24 plus 1.2M others (small, medium, random bit patterns up to 2^1023), so a
faithful fdlibm port matches both. A first run seemed to differ on 8% of large arguments; the inputs themselves differed
(they were built with `**`, which node 24+ computes with the platform's `pow`).

## Options

Measured: a micro-benchmark in WasmGC, 10M calls of a function that leaves two doubles for its caller (median of five,
ns per call; baseline is one f64 result). Sizes are estimates from the ported members: `exp` adds 726 B, `atan2` 951 B
to a standalone program, about 14.6 B per dialect line; today `sin`+`cos`+`tan` add 485 B.

| | Mechanism | ns/call node 22 / 25 (baseline 0.74 / 1.06) | Bytes the mechanism adds | Prepared path | Linear |
| --- | --- | --- | --- | --- | --- |
| **A** | Array-free: three pure leaves recompute `n`, `y0`, `y1`; the kernel rewritten to compute digits on demand | 3× the reduction on every call | none | nothing new | nothing new |
| **B** | One module scratch: an `(array (mut f64))` of 82 slots in a global (initialised by a constant expression), behind f64-ABI leaves `__math_scratch_get(i)` / `__math_scratch_set(i, v)`; `rem_pio2` writes `y0`, `y1` to slots 0, 1 and the kernel uses slots 2–81; `ipio2` an immutable `array.new_fixed` global | 3.24 / 2.49 (array in a global) | ~60 B (one type, two globals, two helpers) + ~600 B for `ipio2` as data | one new resource: array type + globals, beside the leaves (precedent: the Ryu table globals of `native-number-format`) | a static memory region |
| **C** | Multi-value: `rem_pio2` returns `(n, y0, y1)`; the kernel keeps its arrays in per-call GC arrays | 1.69 / 1.41 (multi-value); 66 / 76 for the four per-call arrays | ~10 B (array type) | multi-result leaves (`planF64Leaves` fixes `[F64]`), a dialect syntax for tuples, and a typed buffer helper (the `__nfd_new` pattern) | multi-value works; arrays need memory |
| *(B′)* | B with `y0`, `y1` in two scalar f64 globals and only the kernel in the array | 1.08 / 1.15 (scalar globals) | +22 B over B | as B | as B |

Correctness: A is a rewrite of the reference, so exact agreement must be shown, not inherited. B, B′ and C keep the
reference's arithmetic line for line, so they are exact by construction (checked by the existing `Object.is` test
against node on the extended input set). Standalone and WASI: B, B′ and C need only WasmGC features both targets have
(globals, arrays, multi-value); A needs nothing.

gc byte impact. Whatever the mechanism, the bodies dominate: about 370 dialect lines (`rem_pio2` ~90, kernel ~170,
`k_sin/k_cos/k_tan` ~70, wrappers ~40) → ~5.4 KB, plus `ipio2` (0.6 KB as array data in B, ~1.2 KB as a comparison
ladder function in A and C). Against 485 B today, that is +5.5 to +6.5 KB. Because of #7897 (the realm's `Math`
namespace embeds every library body as a closure), every gc program that builds the global object pays it: 1366 of
2226 sample binaries at main c4019762 (#7895's A/B), not only programs that call `sin`. The mechanism's own share is
under 0.1 KB in B/B′ and ~0.6 KB more for A/C's table function.

Code quality (IR rule). B adds one resource with one shape (a typed scratch and its two accessors), used by one
family, and keeps the port auditable against fdlibm. C spreads a new capability across the dialect, the self-host
builder, the leaf planner and the linear backend for one function, the speculative-abstraction case the rule forbids
unless a second user exists. A is the smallest compiler change but the largest and hardest-to-audit port; #7566
already limits it to "under about 250 lines and agrees on the full spike set".

## Recommendation

**B, with B′'s scalar globals for `y0` and `y1`.** It is exact by construction, adds no new kind of leaf, keeps the
medium-argument path (every argument below 1.6e6) at the scalar-global cost (+0.1 to +0.3 ns per call over a plain
return), and puts the array cost only on the Payne–Hanek path. The `ipio2` table becomes data in the same resource
instead of a 66-step comparison ladder. The Prepared work is one resource beside the f64 leaves, which #7566's
slice 12 already plans. Its gc byte cost is the bodies', and #7897 is what bounds it.

If the owner prefers a single slot kind, plain B costs about 1.3 to 2.2 ns more per call on the medium path. It is still exact
and has the same resource.

## Decision (2026-12-07, lead)

**B′.** Exact by construction, cheapest on the medium path, no new dialect capability. The issue stays `blocked`: its
implementation changes gc output (about +6 KB on every Math-embedding program), so it waits for the owner together with
#7895, and the lead recommends #7897 (embed only reachable Math members) first.

## Implementation Plan (B′)

- **Modules**:
  - `src/stdlib/math/rem-pio2.ts`: `__math_rem_pio2`, `__math_kernel_rem_pio2`.
  - `src/stdlib/math/trig-kernels.ts`: `__kernel_sin`, `__kernel_cos`, `__kernel_tan`.
  - `src/stdlib/math/trig.ts`: `Math_sin`, `Math_cos`, `Math_tan`.
  - `src/stdlib/math/scratch.ts`: the scratch declarations, with their physical bodies in `src/wasm/physical/`, as for
    the word helpers.
- **Removed**: `REDUCE_TRIG`, `SIN`, `COS`, `TAN` from `src/stdlib/math.ts`; the `math.reduce-trig` intrinsic and its
  provider; the manifest dependencies of `math.sin`, `math.cos`, `math.tan` (#7674's path).
- **Prepared**: one resource for the scratch globals and array type, reserved when a selected leaf's callee closure
  reaches a scratch accessor.
- **Criteria**:
  - `Object.is` with node 22 and 25 on the accuracy input set, extended with arguments above 1.6e6;
  - `sin(1e22)`, `sin(1.7976931348623157e308)`, `cos(2^1023)` and 1,000,000 arguments above 1.6e6 agree;
  - the 14 Prepared files pass;
  - gc A/B with every changed binary explained (owner OK, as for #7895);
  - prepared bytes, acorn, node 25;
  - fresh review.
