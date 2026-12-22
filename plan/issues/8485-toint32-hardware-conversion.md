---
id: 8485
title: "ToInt32 converts in hardware below 2^63, and a bitwise operand keeps the sum around it in i32"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: performance
area: codegen
language_feature: bitwise-operators
goal: performance
depends_on: []
related: [3739, 3758, 3760, 5125, 5126, 5136]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8485 — a faster exact ToInt32

## Problem

Every `x | 0`, `x ^ y`, `x >>> n`, `Math.imul` and integer typed-array store converts a Number to an int32. #3739 does that
by hand: it takes the exponent and the significand of the double apart and shifts, 29 instructions with three branches.
In a loop such as `s = (s + ((i * 17) ^ (i >>> 3))) | 0` that is most of the time.

Two more things cost where the operands are Numbers:

- `(s + (x ^ y)) | 0` leaves i32 for the sum on the legacy path as soon as `x` or `y` is not an i32 itself, although
  `x ^ y` always is one.
- An i32 that has just been widened to a Number, and a constant, go through the whole conversion.

## Implementation Plan

1. `emitWasmInt32Coercion` (`src/backend/wasmgc/lowering/wasm-int32-coercion.ts`), the one owner of the conversion: below
   2^63 the truncated value fits an i64, so `i64.trunc_sat_f64_s` and `i32.wrap_i64` give the exact answer. From there on the
   significand is shifted as before; NaN, the infinities and everything from 2^84 on give 0. It needs three scratch locals
   instead of four.
2. The same function drops a widening `f64.convert_i32_s/u` right in front of it, and converts a constant itself.
   The legacy bitwise operators convert the right operand before they store it, so that this applies to it too.
3. `compileBinaryExpression`: an operand of a bitwise operator may be any expression of the static type number. It is
   converted, and the arithmetic around the operator stays in i32.
4. The fast int32 comparison asked the same predicate and accepted `a + b` and `a >>> 0`, which are no int32 values:
   `a < (b >>> 0)` answered `false` for `a = 2147483647, b = -1` on the legacy path. It now has a predicate of its own.
5. i32 arithmetic is exact mod 2^32, f64 arithmetic rounds past 2^53. The old rule asked for one small literal per product and
   nothing for sums, so `(x | 0) * 2097151 * 2097151 | 0` was wrong, in the IR too, and point 3 would have opened that to
   every Number. Now each intermediate result carries a bound on its magnitude (`exactArithmeticMagnitude`,
   `src/ir/numeric/i32-pure-bitwise.ts`, used by the IR and by legacy) and has to stay within 2^53.
6. The i32 arithmetic of legacy read a local with a bare `local.get`, past the check for the temporal dead zone. It takes the
   ordinary read now.

## Acceptance criteria

- [x] ToInt32 equals `x | 0` of the JS engine for the edge values of every exponent, and for random doubles.
- [x] Random bitwise expressions compute what JS computes on the ordinary, legacy and Prepared path.
- [x] Loops of bitwise arithmetic are faster, and none is slower.

## Results (2026-12-22)

Standalone, best of 25 interleaved runs in ms, 4 million operations each, on a loaded machine:

| Loop | `main` ordinary | now | `main` legacy | now |
| --- | --- | --- | --- | --- |
| `s + (x \| 0)`, `x` a fraction | 8.0 | 6.1 | 22.2 | 6.0 |
| `s + (x \| 0)`, `x` above 2^63 | 4.8 | 4.5 | 24.7 | 4.5 |
| `Math.imul(s ^ i, 16777619)`, `s` a Number | 45.5 | 33.6 | 50.6 | 31.3 |
| `((s >>> 0) * 3 + 1) >>> 0` | 41.7 | 36.6 | 42.2 | 29.9 |
| `(s + ((i * 17) ^ (i >>> 3))) \| 0`, int32 counter | 2.2 | 2.3 | 2.2 | 2.3 |

- ToInt32: 1.4 million values, each exponent with its edge values and random doubles, none differs from the JS engine.
- 8704 comparisons of sums and `>>>` with an int32: none is wrong, 13 are on `main`.
- 1600 random functions of sums and products over bitwise operations: none is wrong.
- 268 random programs of bitwise expressions on the ordinary, legacy and Prepared path: none is wrong.
