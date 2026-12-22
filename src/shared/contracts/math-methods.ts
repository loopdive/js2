// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MathExtrema } from "./math-extrema.js";

/**
 * Parameter counts and lowering plans of the numeric Math intrinsics. A plan names the backend's own form, or a library
 * body: `library: "exact"` where that body is in `EXACT_MATH_LIBRARY` (`src/stdlib/math/`), so every path can write it.
 */
export const NUMERIC_MATH_METHODS = {
  abs: { arity: 1, intrinsic: "math.abs", op: "f64.abs" },
  sqrt: { arity: 1, intrinsic: "math.sqrt", op: "f64.sqrt" },
  floor: { arity: 1, intrinsic: "math.floor", op: "f64.floor" },
  fround: { arity: 1, intrinsic: "math.fround", sequence: "f64.fround" },
  ceil: { arity: 1, intrinsic: "math.ceil", op: "f64.ceil" },
  clz32: { arity: 1, intrinsic: "math.clz32", composite: "math.clz32" },
  imul: { arity: 2, intrinsic: "math.imul", composite: "math.imul" },
  max: { arity: 2, intrinsic: "math.max", composite: "math.max" },
  min: { arity: 2, intrinsic: "math.min", composite: "math.min" },
  trunc: { arity: 1, intrinsic: "math.trunc", op: "f64.trunc" },
  asin: { arity: 1, intrinsic: "math.asin", library: "exact" },
  acos: { arity: 1, intrinsic: "math.acos", library: "exact" },
  asinh: { arity: 1, intrinsic: "math.asinh" },
  acosh: { arity: 1, intrinsic: "math.acosh" },
  atan: { arity: 1, intrinsic: "math.atan", library: "exact" },
  atanh: { arity: 1, intrinsic: "math.atanh" },
  cbrt: { arity: 1, intrinsic: "math.cbrt" },
  round: { arity: 1, intrinsic: "math.round", library: "exact" },
  sign: { arity: 1, intrinsic: "math.sign", library: "exact" },
  sin: { arity: 1, intrinsic: "math.sin" },
  cos: { arity: 1, intrinsic: "math.cos" },
  tan: { arity: 1, intrinsic: "math.tan" },
  sinh: { arity: 1, intrinsic: "math.sinh" },
  cosh: { arity: 1, intrinsic: "math.cosh" },
  tanh: { arity: 1, intrinsic: "math.tanh" },
  exp: { arity: 1, intrinsic: "math.exp", library: "exact" },
  expm1: { arity: 1, intrinsic: "math.expm1" },
  log: { arity: 1, intrinsic: "math.log", library: "exact" },
  log10: { arity: 1, intrinsic: "math.log10" },
  log1p: { arity: 1, intrinsic: "math.log1p" },
  log2: { arity: 1, intrinsic: "math.log2" },
  pow: { arity: 2, intrinsic: "math.pow", library: "exact" },
  atan2: { arity: 2, intrinsic: "math.atan2", library: "exact" },
} as const;

/** The numeric Math methods that convert their parameters only; `min` and `max` convert every argument. */
export type FixedMathMethod = Exclude<keyof typeof NUMERIC_MATH_METHODS, MathExtrema>;
/**
 * (#8511) The fixed methods a call through the realm answers. An algorithm for another, which has no backend form and no
 * exact body, would refuse every program that only holds the method as a value.
 */
export const WRITTEN_FIXED_MATH_METHODS: readonly FixedMathMethod[] = Object.entries(NUMERIC_MATH_METHODS).flatMap(
  ([name, plan]) => {
    const written = "op" in plan || "sequence" in plan || "composite" in plan || "library" in plan;
    return written && name !== "min" && name !== "max" ? [name as FixedMathMethod] : [];
  },
);

/** ECMAScript Math function lengths (§21.3.2), including methods without a numeric intrinsic. */
export const MATH_METHOD_LENGTHS: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(Object.entries(NUMERIC_MATH_METHODS).map(([name, plan]) => [name, plan.arity])),
  f16round: 1,
  hypot: 2,
  random: 0,
  sumPrecise: 1,
});
