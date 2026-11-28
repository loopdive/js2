// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Math library functions that still compute by a short series and so differ
 * from the reference by up to 1e8 ulp (#7566). Each one leaves this file when
 * its replacement lands in `src/stdlib/math/`; the dialect rules are stated
 * there (`index.ts`).
 */
import { MATH_EXP, MATH_LOG } from "./math/exp-log.js";
import type { MathLibraryFunction } from "./math/index.js";

/**
 * Math.cbrt — cube root via Newton's method (8 iterations, seeded with
 * copysign(sqrt(sqrt(|x|)), x)). Mirrors the hand version exactly: for
 * x < 0 every Newton step is the exact IEEE negation of the positive
 * run, so seeding with -sqrt(sqrt(|x|)) and iterating signed matches
 * the deleted copysign-seeded body bit-for-bit.
 */
const CBRT_SOURCE = `
export function Math_cbrt(x: number): number {
  if (x === 0) return x;
  if (x !== x) return x;
  let ax: number = Math.abs(x);
  if (ax > 1.7976931348623157e308) return x;
  let guess: number = Math.sqrt(Math.sqrt(ax));
  if (x < 0) guess = -guess;
  let i: number = 8;
  while (i > 0) {
    guess = (guess * 2 + x / (guess * guess)) / 3;
    i = i - 1;
  }
  return guess;
}
`;

/**
 * Math.sinh = (exp(x) - 1/exp(x)) / 2. §21.3.2.31: sinh(±0) = ±0.
 * ±Infinity specials dropped: Math_exp(+Inf)=Inf → (Inf - 0)/2 = Inf;
 * Math_exp(-Inf)=0 → (0 - Inf)/2 = -Inf — identical to the hand ladder.
 */
const SINH_SOURCE = `
export function Math_sinh(x: number): number {
  if (x !== x) return x;
  if (x === 0) return x;
  let ep: number = Math_exp(x);
  return (ep - 1 / ep) / 2;
}
`;

/**
 * Math.cosh = (exp(x) + 1/exp(x)) / 2.
 * ±Infinity special dropped: exp(±Inf) ∈ {Inf, 0} → (Inf+0)/2 = Inf both ways.
 */
const COSH_SOURCE = `
export function Math_cosh(x: number): number {
  if (x !== x) return x;
  let ep: number = Math_exp(x);
  return (ep + 1 / ep) / 2;
}
`;

/**
 * Math.tanh = (exp(2x) - 1) / (exp(2x) + 1), saturated at |x| > 20.
 * §21.3.2.34: tanh(±0) = ±0.
 */
const TANH_SOURCE = `
export function Math_tanh(x: number): number {
  if (x !== x) return x;
  if (x > 20) return 1;
  if (x < -20) return -1;
  if (x === 0) return x;
  let e2x: number = Math_exp(x * 2);
  return (e2x - 1) / (e2x + 1);
}
`;

/**
 * Math.asinh = sign(x) * log(|x| + sqrt(x*x + 1)).
 * asinh(±0) = ±0 handled up front (the ternary sign-restore cannot
 * produce -0). ±Infinity specials dropped: log(Inf + Inf) = Inf via the
 * Math_log special ladder, sign restored by the ternary. The log
 * argument is > 1 for every remaining x, so r > 0 and `x < 0 ? -r : r`
 * equals the hand version's copysign(r, x).
 */
const ASINH_SOURCE = `
export function Math_asinh(x: number): number {
  if (x !== x) return x;
  if (x === 0) return x;
  let r: number = Math_log(Math.abs(x) + Math.sqrt(x * x + 1));
  return x < 0 ? -r : r;
}
`;

/**
 * Math.acosh = log(x + sqrt(x*x - 1)); domain x >= 1.
 */
const ACOSH_SOURCE = `
export function Math_acosh(x: number): number {
  if (x !== x) return x;
  if (x < 1) return 0 / 0;
  if (x === 1) return 0;
  return Math_log(x + Math.sqrt(x * x - 1));
}
`;

/**
 * Math.atanh = 0.5 * log((1+x)/(1-x)); domain |x| <= 1. atanh(±0) = ±0.
 * x === ±1 specials dropped: (2)/(0) = +Inf → log = +Inf, and
 * (0)/(2) = 0 → log(0) = -Inf via the Math_log special ladder —
 * identical to the hand version's explicit returns.
 */
const ATANH_SOURCE = `
export function Math_atanh(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1) return 0 / 0;
  if (x === 0) return x;
  return Math_log((1 + x) / (1 - x)) * 0.5;
}
`;

/**
 * Math.expm1 = exp(x) - 1, Taylor (order 4) below |x| < 1e-5 for
 * precision. expm1(±0) = ±0. ±Infinity specials dropped:
 * exp(Inf)-1 = Inf; exp(-Inf)-1 = -1 — identical to the hand ladder.
 */
const EXPM1_SOURCE = `
export function Math_expm1(x: number): number {
  if (x !== x) return x;
  if (x === 0) return x;
  if (Math.abs(x) < 1e-5) {
    return x + x * x * 0.5 + x * x * x * (1 / 6) + x * x * x * x * (1 / 24);
  }
  return Math_exp(x) - 1;
}
`;

/**
 * Math.log1p = log(1 + x), Taylor (order 3) below |x| < 1e-4.
 * log1p(±0) = ±0 falls out of the Taylor arm (x - (+0) keeps the sign
 * of x, matching the hand instruction sequence). x === -1 → -Inf and
 * x < -1 → NaN both fall out of Math_log's own ladder (log(0) = -Inf,
 * log(negative) = NaN).
 */
const LOG1P_SOURCE = `
export function Math_log1p(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) < 1e-4) {
    return x - x * x * 0.5 + x * x * x * (1 / 3);
  }
  return Math_log(1 + x);
}
`;

/**
 * Math.log2 — range reduction to `f ∈ [sqrt(0.5), sqrt(2)]` (`x = f · 2^e`)
 * and the `atanh` series `2t(1 + t²/3 + t⁴/5 + …)`, `t = (f-1)/(f+1)`, then
 * `log2(f) = log(f) · LOG2E` added to the exponent `e`. The hand version's
 * `if (f === 1) return e;` short-circuit is dropped: at `f === 1` the series
 * yields `t = 0 → p = 0 → 0·LOG2E + e = e` exactly, so the result is
 * bit-identical without the branch. LOG2E = 1.4426950408889634. (#3204)
 */
const LOG2_SOURCE = `
export function Math_log2(x: number): number {
  if (x < 0) return 0 / 0;
  if (x === 0) return -1 / 0;
  if (x !== x) return x;
  if (x > 1.7976931348623157e308) return x;
  if (x === 1) return 0;
  let e: number = 0;
  let f: number = x;
  while (f >= 2) { f = f * 0.5; e = e + 1; }
  while (f < 0.5) { f = f * 2; e = e - 1; }
  if (f > 1.4142135623730951) { f = f * 0.5; e = e + 1; }
  let t: number = (f - 1) / (f + 1);
  let t2: number = t * t;
  let p: number = ((((((t2 * (1 / 13) + 1 / 11) * t2 + 1 / 9) * t2 + 1 / 7) * t2 + 1 / 5) * t2 + 1 / 3) * t2 + 1) * t * 2;
  return p * 1.4426950408889634 + e;
}
`;

/**
 * __math_reduce_trig — Cody-Waite reduction of `x` to `[-π, π]`.
 * `n = floor(x / 2π + 0.5)` then a two-step `x - n·(2π_hi) - n·(2π_lo)`
 * subtraction (`2π_hi = 6.283185307179586`, `2π_lo = 1.2246467991473532e-16`)
 * for extra precision. `INV_TWO_PI = 0.15915494309189535` (= 1/2π, exact
 * round-trip). Mirrors the deleted hand `Instr[]` op-for-op (`x * INV`,
 * `+ 0.5`, `Math.floor`, then the left-associated double subtract), so
 * bit-identical. Leaf helper (no callees). (#3204 follow-up)
 */
const REDUCE_TRIG_SOURCE = `
export function __math_reduce_trig(x: number): number {
  let n: number = Math.floor(x * 0.15915494309189535 + 0.5);
  return x - n * 6.283185307179586 - n * 1.2246467991473532e-16;
}
`;

/**
 * Math.sin — range-reduce to `[-π, π]` via `__math_reduce_trig`, then the
 * odd Taylor polynomial in Horner form `r·(1 + r²(-1/6 + r²(1/120 + …)))`.
 * Special ladder mirrors the hand version exactly: NaN → NaN, `|x| == ∞` →
 * NaN (spelled `Math.abs(x) > MAX_VALUE`; NaN already returned), `x === 0`
 * → x (preserves -0). The `- 1/N` subtractions are the exact IEEE
 * equivalent of the hand `+ f64.const(-1/N)` adds. (#3204 follow-up)
 */
const SIN_SOURCE = `
export function Math_sin(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1.7976931348623157e308) return 0 / 0;
  if (x === 0) return x;
  let r: number = __math_reduce_trig(x);
  let r2: number = r * r;
  return ((((((r2 * (1 / 6227020800) - 1 / 39916800) * r2 + 1 / 362880) * r2 - 1 / 5040) * r2 + 1 / 120) * r2 - 1 / 6) * r2 + 1) * r;
}
`;

/**
 * Math.cos — same range reduction, even Taylor polynomial
 * `1 + r²(-1/2 + r²(1/24 + …))`. NaN → NaN, `|x| == ∞` → NaN. No `x === 0`
 * short-circuit needed (cos(0) falls out of the series as exactly 1, which
 * the hand version also computed rather than special-cased). (#3204 follow-up)
 */
const COS_SOURCE = `
export function Math_cos(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1.7976931348623157e308) return 0 / 0;
  let r: number = __math_reduce_trig(x);
  let r2: number = r * r;
  return ((((((r2 * (1 / 479001600) - 1 / 3628800) * r2 + 1 / 40320) * r2 - 1 / 720) * r2 + 1 / 24) * r2 - 1 / 2) * r2 + 1);
}
`;

/**
 * Math.atan — argument reduction to `|t| ≤ tan(22.5°)` via two SEQUENTIAL
 * mid-body statement-ifs (the from-ast subset takes mid-body ifs without an
 * else), then the odd minimax polynomial. Equivalent to the hand version's
 * `if ax > 2.414… {…} else if ax > 0.414… {…}`: the first branch sets
 * `ax = -1/ax ∈ (-0.414…, 0)`, so the second guard is then always false —
 * exactly the else semantics. Natural statement-if form (a `let`/reassign
 * following a non-returning mid-body if); the from-ast overlay mis-scoping
 * that once forced a ternary rewrite was fixed in #2856 (structurizer
 * materialized-leak) + #2981. The final `copysign(r, x)` is `x < 0 ? -r : r`
 * (r > 0 for every remaining x since the +∞/−∞/0 cases returned early, so
 * this equals copysign bit-for-bit). ±∞ → ±π/2, NaN → NaN, 0 → x (keeps
 * -0). Leaf (no callees). (#3204 follow-up)
 */
const ATAN_SOURCE = `
export function Math_atan(x: number): number {
  if (x !== x) return x;
  if (x > 1.7976931348623157e308) return 1.5707963267948966;
  if (x < -1.7976931348623157e308) return -1.5707963267948966;
  if (x === 0) return x;
  let ax: number = Math.abs(x);
  let offset: number = 0;
  // Two SEQUENTIAL bare ifs (the from-ast subset takes mid-body ifs without
  // an else). Equivalent to the hand version's if/else-if: when the first
  // branch fires it sets ax = -1/ax ∈ (-0.414…, 0), so the second guard
  // (ax > 0.414…) is then always false — exactly the else semantics.
  if (ax > 2.414213562373095) {
    offset = 1.5707963267948966;
    ax = -(1 / ax);
  }
  if (ax > 0.414213562373095) {
    offset = 0.7853981633974483;
    ax = (ax - 1) / (ax + 1);
  }
  let t2: number = ax * ax;
  let p: number = (((((((t2 * (-1 / 15) + 1 / 13) * t2 - 1 / 11) * t2 + 1 / 9) * t2 - 1 / 7) * t2 + 1 / 5) * t2 - 1 / 3) * t2 + 1) * ax;
  let r: number = p + offset;
  return x < 0 ? -r : r;
}
`;

/**
 * Math.tan = sin/cos. NaN → NaN, `|x| == ∞` → NaN; otherwise
 * `Math_sin(x) / Math_cos(x)`. (#3204 follow-up)
 */
const TAN_SOURCE = `
export function Math_tan(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1.7976931348623157e308) return 0 / 0;
  return Math_sin(x) / Math_cos(x);
}
`;

/**
 * Math.asin = atan(x / sqrt(1 - x²)). Domain guard `|x| > 1` → NaN; the
 * endpoints x = ±1 return ±π/2 directly (the general expression would
 * divide by sqrt(0) = 0). NaN → NaN. (#3204 follow-up)
 */
const ASIN_SOURCE = `
export function Math_asin(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1) return 0 / 0;
  if (x === 1) return 1.5707963267948966;
  if (x === -1) return -1.5707963267948966;
  return Math_atan(x / Math.sqrt(1 - x * x));
}
`;

/**
 * Math.acos = π/2 - asin(x) = π/2 - atan(x / sqrt(1 - x²)). Domain guard
 * `|x| > 1` → NaN; x = 1 → 0, x = -1 → π. NaN → NaN. (#3204 follow-up)
 */
const ACOS_SOURCE = `
export function Math_acos(x: number): number {
  if (x !== x) return x;
  if (Math.abs(x) > 1) return 0 / 0;
  if (x === 1) return 0;
  if (x === -1) return 3.141592653589793;
  return 1.5707963267948966 - Math_atan(x / Math.sqrt(1 - x * x));
}
`;

/**
 * Math.atan2(y, x) — binary, pure f64 (#3226 pointer: NOT a dialect gap,
 * just 2-arg, so it flows through the generalized #3161 typed path with
 * `paramTypes: [F64, F64]`; the sole callee `Math_atan` stays unary f64).
 * Mirrors the deleted hand `Instr[]` body op-for-op — and, crucially,
 * calls the SAME self-hosted `Math_atan`, so results are bit-identical to
 * the hand version (they share that polynomial), not merely to JS Math.atan2.
 *
 * Dialect encodings of the hand ops:
 *   - NaN in either arg → return that NaN;
 *   - `copysign(mag, y)` with `mag >= 0` is `y < 0 ? -mag : mag` in the
 *     finite-nonzero-y branches (the sign of y is exactly its sign bit),
 *     and `1 / y < 0 ? -mag : mag` in the `y === 0` branch (probing the
 *     sign of ±0 via 1/±0 = ±Infinity);
 *   - `copysign(0, y)` for finite nonzero y is `y * 0` (IEEE multiply
 *     carries y's sign into the zero: (-5)*0 = -0, 5*0 = +0);
 *   - `x === ±Infinity` is `x > MAX_VALUE` / `x < -MAX_VALUE` (only ±Inf
 *     exceeds the finite max), `|y| === Infinity` is
 *     `Math.abs(y) > MAX_VALUE` (NaN already returned).
 * Constants are the exact f64s the hand body used: π = 3.141592653589793,
 * 3π/4 = 2.356194490192345, π/4 = 0.7853981633974483, π/2 = 1.5707963267948966.
 */
const ATAN2_SOURCE = `
export function Math_atan2(y: number, x: number): number {
  if (y !== y) return y;
  if (x !== x) return x;
  if (y === 0) {
    if (x > 0) return y;
    if (x < 0) return 1 / y < 0 ? -3.141592653589793 : 3.141592653589793;
    if (1 / x > 0) return y;
    return 1 / y < 0 ? -3.141592653589793 : 3.141592653589793;
  }
  if (x > 1.7976931348623157e308) {
    if (Math.abs(y) > 1.7976931348623157e308) return y < 0 ? -0.7853981633974483 : 0.7853981633974483;
    return y * 0;
  }
  if (x < -1.7976931348623157e308) {
    if (Math.abs(y) > 1.7976931348623157e308) return y < 0 ? -2.356194490192345 : 2.356194490192345;
    return y < 0 ? -3.141592653589793 : 3.141592653589793;
  }
  if (Math.abs(y) > 1.7976931348623157e308) return y < 0 ? -1.5707963267948966 : 1.5707963267948966;
  if (x > 0) return Math_atan(y / x);
  if (x < 0) {
    let a: number = Math_atan(y / x);
    return y >= 0 ? a + 3.141592653589793 : a - 3.141592653589793;
  }
  return y < 0 ? -1.5707963267948966 : 1.5707963267948966;
}
`;

/**
 * Math.log10 = `log(x) · LOG10E` with a round-to-nearest-integer correction
 * for exact powers of 10. #3226: the hand body's `f64.nearest` is AVOIDABLE —
 * the correction is gated by `|result - round| < 1e-12`, and within that guard
 * `Math.floor(result + 0.5)` (Math.floor is whitelisted) is bit-identical to
 * `f64.nearest` (the round-half-to-even tie at `x.5` is ~0.5 from any integer,
 * so it never enters the guard; both paths return the raw `result` there).
 * One sign-of-zero fix-up: `f64.nearest` preserves the sign of a near-zero
 * input (nearest(-4.3e-13) = -0) whereas `Math.floor(result + 0.5)` yields +0,
 * so when the rounded value is 0 the sign is restored from `result`
 * (`result < 0 ? -0 : 0`) — needed for `log10` of values just below 1.
 * LOG10E = 0.4342944819032518. Domain/specials fall out of `Math_log`'s own
 * ladder (log(≤0)/NaN/±Inf) then flow through the guard unchanged.
 */
const LOG10_SOURCE = `
export function Math_log10(x: number): number {
  let result: number = Math_log(x) * 0.4342944819032518;
  let rounded: number = Math.floor(result + 0.5);
  if (Math.abs(result - rounded) < 1e-12) {
    if (rounded === 0) return result < 0 ? -0 : 0;
    return rounded;
  }
  return result;
}
`;

/**
 * Math.pow(b, e) — binary, pure f64 (#3226: NOT a dialect gap). Mirrors the
 * hand `Instr[]` body's special-case ladder op-for-op, then two shared cores:
 *   - integer-exponent fast path (`trunc(e)===e && |e| < 2^31`): exact
 *     exponentiation-by-SQUARING, the f64 encoding of the hand i32 loop
 *     (`powN & 1` → `powN - Math.floor(powN/2)*2 === 1`, `powN >>> 1` →
 *     `Math.floor(powN/2)`) — bit-identical for the non-negative integer counter;
 *   - general path `Math_exp(e * Math_log(|b|/b))` — calls the SAME self-hosted
 *     exp/log, so bit-identical to the hand version (which shares those cores).
 * `i32.and` boolean combines become `&&`; `-0` results use a `-0` literal
 * (survives the IR path) or `b` itself (which is -0 in the neg-zero-base arm);
 * `±Infinity` via `1 / 0` / `-1 / 0`; NaN-out via `0 / 0`. §21.3.2.26 corner
 * `pow(±1, ±Infinity) → NaN` is preserved (checked before the base==1 arm).
 */
const POW_SOURCE = `
export function Math_pow(b: number, e: number): number {
  if (e === 0) return 1;
  if (b !== b) return b;
  if (e !== e) return e;
  if (Math.abs(b) === 1 && Math.abs(e) > 1.7976931348623157e308) return 0 / 0;
  if (b === 1) return 1;
  if (e === 1) return b;
  if (e === -1) return 1 / b;
  if (e === 0.5) return Math.sqrt(b);
  if (e === 2) return b * b;
  if (b === 0) {
    if (1 / b < 0 && e === Math.trunc(e) && Math.floor(Math.trunc(e) / 2) * 2 !== Math.trunc(e)) {
      if (e > 0) return b;
      return 1 / b;
    }
    if (e > 0) return 0;
    return 1 / 0;
  }
  if (b > 1.7976931348623157e308) {
    if (e > 0) return 1 / 0;
    return 0;
  }
  if (b < -1.7976931348623157e308) {
    if (e === Math.trunc(e) && Math.floor(Math.trunc(e) / 2) * 2 !== Math.trunc(e)) {
      if (e > 0) return -1 / 0;
      return -0;
    }
    if (e > 0) return 1 / 0;
    return 0;
  }
  if (e === Math.trunc(e) && Math.abs(e) < 2147483648) {
    let powRes: number = 1;
    let powBase: number = b;
    let powN: number = Math.abs(e);
    while (powN > 0) {
      let half: number = Math.floor(powN / 2);
      if (powN - half * 2 === 1) { powRes = powRes * powBase; }
      powBase = powBase * powBase;
      powN = half;
    }
    if (e < 0) { powRes = 1 / powRes; }
    return powRes;
  }
  if (b < 0) {
    if (e !== Math.trunc(e)) return 0 / 0;
    let res: number = Math_exp(e * Math_log(Math.abs(b)));
    if (Math.floor(Math.trunc(e) / 2) * 2 !== Math.trunc(e)) return -res;
    return res;
  }
  return Math_exp(e * Math_log(b));
}
`;

const REDUCE_TRIG: MathLibraryFunction = {
  name: "__math_reduce_trig",
  arity: 1,
  callees: [],
  source: REDUCE_TRIG_SOURCE,
};
const SIN: MathLibraryFunction = { name: "Math_sin", arity: 1, callees: [REDUCE_TRIG], source: SIN_SOURCE };
const COS: MathLibraryFunction = { name: "Math_cos", arity: 1, callees: [REDUCE_TRIG], source: COS_SOURCE };
const ATAN: MathLibraryFunction = { name: "Math_atan", arity: 1, callees: [], source: ATAN_SOURCE };

/** In library order (see `MATH_LIBRARY`): these precede `round` and `sign`. */
export const LEGACY_CORE_FUNCTIONS: readonly MathLibraryFunction[] = [
  REDUCE_TRIG,
  SIN,
  COS,
  ATAN,
  { name: "Math_tan", arity: 1, callees: [SIN, COS], source: TAN_SOURCE },
  { name: "Math_asin", arity: 1, callees: [ATAN], source: ASIN_SOURCE },
  { name: "Math_acos", arity: 1, callees: [ATAN], source: ACOS_SOURCE },
  { name: "Math_atan2", arity: 2, callees: [ATAN], source: ATAN2_SOURCE },
  { name: "Math_log2", arity: 1, callees: [], source: LOG2_SOURCE },
  { name: "Math_log10", arity: 1, callees: [MATH_LOG], source: LOG10_SOURCE },
  { name: "Math_pow", arity: 2, callees: [MATH_EXP, MATH_LOG], source: POW_SOURCE },
  { name: "Math_cbrt", arity: 1, callees: [], source: CBRT_SOURCE },
];

/** In library order: these follow `round` and `sign`. */
export const LEGACY_DERIVED_FUNCTIONS: readonly MathLibraryFunction[] = [
  { name: "Math_sinh", arity: 1, callees: [MATH_EXP], source: SINH_SOURCE },
  { name: "Math_cosh", arity: 1, callees: [MATH_EXP], source: COSH_SOURCE },
  { name: "Math_tanh", arity: 1, callees: [MATH_EXP], source: TANH_SOURCE },
  { name: "Math_asinh", arity: 1, callees: [MATH_LOG], source: ASINH_SOURCE },
  { name: "Math_acosh", arity: 1, callees: [MATH_LOG], source: ACOSH_SOURCE },
  { name: "Math_atanh", arity: 1, callees: [MATH_LOG], source: ATANH_SOURCE },
  { name: "Math_expm1", arity: 1, callees: [MATH_EXP], source: EXPM1_SOURCE },
  { name: "Math_log1p", arity: 1, callees: [MATH_LOG], source: LOG1P_SOURCE },
];
