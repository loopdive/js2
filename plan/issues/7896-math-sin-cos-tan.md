---
id: 7896
title: "Math library slice 3: Math.sin, cos, tan from V8's own algorithms (rem_pio2 storage design)"
status: done
created: 2026-12-07
updated: 2026-12-22
completed: 2026-12-22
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
related: [7566, 7895, 7897, 7666, 7674, 8402]
---

# #7896 — `Math.sin`, `cos`, `tan` in the math library

#7566 open question 2 (how `__ieee754_rem_pio2` returns its two doubles and where `__kernel_rem_pio2` keeps its arrays)
is decided: **B′ (lead, 2026-12-07)**.

**Owner approval, 2026-12-22:** the project owner approved the output change of the JS-environment lane that this
issue causes. The approval covers #7896 only, not #7897. The issue is therefore no longer blocked.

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
  head and tail). For |x| < 2^20·π/2 ≈ 1.6e6 this is three-stage Cody–Waite arithmetic, which also reads the table
  `npio2_hw[32]` (high words of n·π/2, to skip the third stage). Above that it splits x into three 24-bit pieces
  `tx[3]` and calls the kernel.
- `__kernel_rem_pio2(x, y, e0, nx, prec)` (Payne–Hanek) works on four arrays of up to 20 entries (`iq`, `f`, `fq`,
  `q`), indexed by loop variables, and reads two tables: `ipio2[66]` (24-bit digits of 2/π) and `PIo2[8]` (π/2 in
  24-bit pieces, for `fq[i] = Σ PIo2[j]·q[i−j]`).
- `__kernel_sin/cos/tan(x, y, k)`: polynomials over `(x, y)`; no storage.

Storage inventory, and where each item lives under B′:

| Item | Size | Kind | Lives in |
| --- | --- | --- | --- |
| `y[0]`, `y[1]` | 2 | out-params of `rem_pio2` | two scalar f64 globals |
| `tx` | 3 | written by `rem_pio2`, read by the kernel | scratch slots 0–2 |
| `iq`, `f`, `fq`, `q` | 4 × 20 | kernel working arrays | scratch slots 3–82 |
| `npio2_hw` | 32 | constant | immutable data |
| `ipio2` | 66 | constant | immutable data |
| `PIo2` | 8 | constant | immutable data |

So the mutable scratch is 83 slots, and the constants are 106 values. The constants go in one immutable
`array.new_fixed` global read through an f64-ABI leaf `__math_trig_table(i)`. Each table is a constant offset into it,
so there is one accessor, not three ladders. As `f64.const` data that is about 106 × 9 B ≈ 950 B: `ipio2` ~600 B,
`npio2_hw` ~290 B, `PIo2` ~70 B.

**Integer work, and why the port stays exact.** The kernel's int32 operations are spelled in the dialect as f64
arithmetic, using the existing word helpers (`src/stdlib/math/words.ts`); no new word helper is needed:

- `(int32_t)z`: `Math.trunc(z)`.
- `a >> s` for a non-negative `a`: `Math.floor(__f64_scale(a, -s))`.
- `a << s`: `__f64_scale(a, s)`.
- `a & (2^k − 1)`: `a − __f64_scale(Math.floor(__f64_scale(a, −k)), k)`.
- `0xffffff − j`, `0x1000000 − j`: plain subtraction.
- The exponent `e0` reads `ix = |hx|`, the high word of |x|: `e0 = Math.floor(__f64_hi(Math.abs(x)) / 2^20) − 1046`.
  `SET_HIGH_WORD(z, ix − (e0 << 20))` lowers the exponent of |x| by `e0` and keeps its significand, so it is
  `__f64_scale(Math.abs(x), −e0)`, exact because it scales by a power of two to a normal result within
  `__f64_scale`'s single-multiply range (`e0` spans −3 to 1000).
- `scalbn`: `__f64_scale`.
- `rem_pio2`'s `tx[i] = (double)(int)(z)`, `z = (z − tx[i])·2^24`: `Math.trunc` and a multiplication.

The kernel's integers (digits, indices, shift counts) stay below 2^24, and products of two 24-bit digits below 2^48.
The high words (`ix`, `npio2_hw`) are about 2^30. All of them stay below 2^53, and every operation above is exact
in f64 over that range (`floor`/`trunc` of an exact value, multiplication or `__f64_scale` by a power of two,
subtraction of integers below 2^53). So each emulated operation returns the same integer as the C operation. The
arithmetic of the reference then runs unchanged on the same values, and the results are bit-identical by construction.
The existing `Object.is` test against node, extended with arguments above 1.6e6 in magnitude (negative ones
included), checks it.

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
| **B** | One module scratch: an `(array (mut f64))` of 85 slots in a global (initialised by a constant expression), behind f64-ABI leaves `__math_scratch_get(i)` / `__math_scratch_set(i, v)`; `rem_pio2` writes `y0`, `y1` to slots 0, 1 and `tx` to 2–4, and the kernel uses 5–84; the 106 table constants in one immutable `array.new_fixed` global | 3.24 / 2.49 (array in a global) | ~70 B (two types, two globals, three accessors) + ~950 B of table data | one new resource: array type + globals, beside the leaves (precedent: the Ryu table globals of `native-number-format`) | a static memory region |
| **C** | Multi-value: `rem_pio2` returns `(n, y0, y1)`; the kernel keeps its arrays in per-call GC arrays | 1.69 / 1.41 (multi-value); 66 / 76 for the four per-call arrays | ~10 B (array type) | multi-result leaves (`planF64Leaves` fixes `[F64]`), a dialect syntax for tuples, and a typed buffer helper (the `__nfd_new` pattern) | multi-value works; arrays need memory |
| *(B′)* | B with `y0`, `y1` in two scalar f64 globals and only the kernel in the array | 1.08 / 1.15 (scalar globals) | +22 B over B | as B | as B |

Correctness: A is a rewrite of the reference, so exact agreement must be shown, not inherited. B, B′ and C keep the
reference's floating-point arithmetic, with its integer work emulated exactly as described above, so they are exact by
construction (checked by the existing `Object.is` test
against node on the extended input set). Standalone and WASI: B, B′ and C need only WasmGC features both targets have
(globals, arrays, multi-value); A needs nothing.

gc byte impact. Whatever the mechanism, the bodies dominate: about 370 dialect lines (`rem_pio2` ~90, kernel ~170,
`k_sin/k_cos/k_tan` ~70, wrappers ~40) → ~5.4 KB, plus the 106 table constants (about 0.95 KB as array data in B/B′, about 2 KB as
comparison ladders in A and C). Against 485 B today, that is +6 to +7 KB. Because of #7897 (the realm's `Math`
namespace embeds every library body as a closure), every gc program that builds the global object pays it: 1366 of
2226 sample binaries at main c4019762 (#7895's A/B), not only programs that call `sin`. The mechanism's own share is
under 0.1 KB in B/B′; A and C pay about 1 KB more for their table functions.

Code quality (IR rule). B adds one resource with one shape (a typed scratch and its two accessors), used by one
family, and keeps the port auditable against fdlibm. C spreads a new capability across the dialect, the self-host
builder, the leaf planner and the linear backend for one function, the speculative-abstraction case the rule forbids
unless a second user exists. A is the smallest compiler change but the largest and hardest-to-audit port; #7566
already limits it to "under about 250 lines and agrees on the full spike set".

## Recommendation (adopted)

**B, with B′'s scalar globals for `y0` and `y1`.** It is exact by construction, adds no new kind of leaf, keeps the
medium-argument path (every argument below 1.6e6) at the scalar-global cost (+0.1 to +0.3 ns per call over a plain
return), and puts the array cost only on the Payne–Hanek path. The `ipio2` table becomes data in the same resource
instead of a 66-step comparison ladder. The Prepared work is one resource beside the f64 leaves, which #7566's
slice 12 already plans. Its gc byte cost is the bodies', and #7897 is what bounds it.

If the owner prefers a single slot kind, plain B costs about 1.3 to 2.2 ns more per call on the medium path. It is still exact
and has the same resource.

## Decision: B′ (lead, 2026-12-07)

Exact by construction, cheapest on the medium path, no new dialect capability. The implementation changes the output
of every program that embeds the `Math` namespace; the lead recommended #7897 (embed only reachable Math members)
first. The owner approved the change on 2026-12-22 without #7897, which stays open.

## Implementation Plan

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
  - `sin(1e22)`, `sin(-1e22)`, `sin(1.7976931348623157e308)`, `sin(-1.7976931348623157e308)`, `cos(2^1023)` and
    1,000,000 arguments above 1.6e6 in magnitude, half of them negative, agree;
  - the 14 Prepared files pass;
  - gc A/B with every changed binary explained (owner OK, as for #7895);
  - prepared bytes, acorn, node 25;
  - fresh review.

## Result (2026-12-22)

Base: edf82fe4a3, the branch of PR 8454 (#8402), on which this branch is stacked. Node 22.23.5 unless stated.

### Where the code moved since the plan

- **The JS-environment lane is gone.** `--target gc` was removed from main by #8057 and refuses to compile, so there
  is no JS-lane binary to compare. The comparison below covers standalone (now the default target), WASI, linear and
  Prepared.
- **Exactness is a contract mark** (#8402): `sin`, `cos`, `tan` are `library: "exact"` in
  `src/shared/contracts/math-methods.ts`. Every table that treated them as legacy follows from it: the f64 leaves, the
  realm's callable members and its catalog.
- **`exactUnaryBoundary`** (`src/ir/realm/realm-static-call.ts`) held special values of the three members for the
  legacy bodies. The arms are deleted; the library body answers.

### Where the implementation differs from the plan

- `__math_kernel_rem_pio2` has its own module, `src/stdlib/math/kernel-rem-pio2.ts`, split into one function per step
  of Payne and Hanek's algorithm; one file for both reductions would have been over 400 lines.
- The reduction runs on |x| and mirrors the result for a negative x, instead of the reference's two copies.
- One array type serves the scratch and the constants. Both array globals are immutable; the constant one is never
  written because no accessor writes it.
- `src/wasm/physical/trig-storage.ts` describes the globals and accessors once. The ordinary pipeline adds them in
  `emitInlineMathFunctions`; a Prepared module reserves them when a planned leaf addresses them.
- `math.reduce-trig` is gone from the features, providers and signatures, and the dependencies of the three members
  with it (#7674).

### Measurements

All on 2026-12-22, base against branch. The result files named here are local and not committed.

- **Accuracy.** `Object.is` agreement with node for `sin`, `cos` and `tan` in `tests/math-library.test.ts`: the plan's
  unary set, the reduction's thresholds, the neighbours of the first 4,000 multiples of pi/2 and of multiples up to
  2^1023, ±1e22, ±2^1023, the largest doubles, and 1,000,000 arguments above 1.6e6 in magnitude, half of them negative.
  Standalone (one module per member) and WASI. The port, run as plain JavaScript on 3,304,204 arguments, had no
  disagreement with node 22.23.5, 24.22.3 or 25.9.0.
- **Shared state.** `tests/issue-7896-math-trig.test.ts`: nested, mixed and repeated calls and calls from an argument's
  `valueOf`, on standalone, WASI and the Prepared path.
- **Prepared test262** (`TEST262_COMPILER_PATH=ir`, standalone, real harness; runs `trig-base` and `trig`): 460 files,
  made of all of `built-ins/Math`, every other file that calls one of the three members, and a neighbour sample.
  425 → 430 pass, `compile_error` 25 → 22, `fail` 10 → 8, no pass lost. The five: `Math/cos/S15.8.2.7_A2`,
  `cos/S15.8.2.7_A3`, `function/S13.2.1_A5_T2`, `function/S13_A18`, `return/S12.9_A4`. So the 7-file cluster of #8402
  passes in full, and so do all files under `Math/sin`, `Math/cos` and `Math/tan`; the other 12 of the 14 ES5 files
  already passed on the base: they pass constant boundary arguments (NaN, ±0, ±Infinity), which `exactUnaryBoundary`
  answered without a call.
- **Standalone and WASI bytes** (`scripts/byte-diff-corpus.mts`, examples plus every 200th test262 file): 255 of 320
  compile on both sides; 142 change. A binary changes exactly when its module holds `Math_sin`, `Math_cos` or
  `Math_tan` (checked on all 255, no exception), mostly through the `Math` namespace of the global object, which
  embeds every member (#7897). Size: +5,235 B least, +6,008 B median, +9,548 B most. The 65 refusals are the same.
- **Size of one function**, plain and with `-O3`: `sin` 11,683 → 17,132 B and 238 → 4,406 B; all three 11,920 →
  18,057 B and 483 → 5,222 B. A program that calls `exp` alone is unchanged.
- **Prepared bytes** (`scripts/prepared-byte-identity.mts`, 805 programs): one changes, `var g = Math.max;`. A program
  that takes a `Math` member as a value holds every exact member (#8402), and three more are exact now (+2 KB).
- **Linear**: 15 one-member programs and the examples compile to the same bytes or the same refusal. `Math.sin` stays
  refused there, as every library member is.
- **Red before this change, corrected here** because this change edits the files: stale lists in
  `issue-3518-provider-verification-ownership`, `issue-3518-semantic-verification-ownership` and
  `issue-3520-compiler-support-abi`.
- **Review** (fresh context, 2026-12-22, of `ce72843d43`): no blocking finding; 8.9 million arguments agree with node
  bit for bit. Three minor findings, fixed in `041d4bdba8`: the third-party notice, a bound that never holds, and a
  library test that listed every disagreement.
