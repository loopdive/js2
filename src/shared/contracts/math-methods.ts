// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Parameter counts and lowering plans of the numeric Math intrinsics. A method without a backend plan (`op`,
 * `sequence`, `composite`) is a library body (`src/stdlib/math`), written from the reference algorithm so that it
 * agrees with node on every input (#7566): the Prepared path never answers a wrong value (#7564).
 */
export const NUMERIC_MATH_METHODS = {
  abs: { arity: 1, intrinsic: "math.abs", op: "f64.abs" },
  sqrt: { arity: 1, intrinsic: "math.sqrt", op: "f64.sqrt" },
  floor: { arity: 1, intrinsic: "math.floor", op: "f64.floor" },
  fround: { arity: 1, intrinsic: "math.fround", sequence: "f64.fround" },
  f16round: { arity: 1, intrinsic: "math.f16round" },
  ceil: { arity: 1, intrinsic: "math.ceil", op: "f64.ceil" },
  clz32: { arity: 1, intrinsic: "math.clz32", composite: "math.clz32" },
  imul: { arity: 2, intrinsic: "math.imul", composite: "math.imul" },
  max: { arity: 2, intrinsic: "math.max", composite: "math.max" },
  min: { arity: 2, intrinsic: "math.min", composite: "math.min" },
  trunc: { arity: 1, intrinsic: "math.trunc", op: "f64.trunc" },
  asin: { arity: 1, intrinsic: "math.asin" },
  acos: { arity: 1, intrinsic: "math.acos" },
  asinh: { arity: 1, intrinsic: "math.asinh" },
  acosh: { arity: 1, intrinsic: "math.acosh" },
  atan: { arity: 1, intrinsic: "math.atan" },
  atanh: { arity: 1, intrinsic: "math.atanh" },
  cbrt: { arity: 1, intrinsic: "math.cbrt" },
  round: { arity: 1, intrinsic: "math.round" },
  sign: { arity: 1, intrinsic: "math.sign" },
  sin: { arity: 1, intrinsic: "math.sin" },
  cos: { arity: 1, intrinsic: "math.cos" },
  tan: { arity: 1, intrinsic: "math.tan" },
  sinh: { arity: 1, intrinsic: "math.sinh" },
  cosh: { arity: 1, intrinsic: "math.cosh" },
  tanh: { arity: 1, intrinsic: "math.tanh" },
  exp: { arity: 1, intrinsic: "math.exp" },
  expm1: { arity: 1, intrinsic: "math.expm1" },
  log: { arity: 1, intrinsic: "math.log" },
  log10: { arity: 1, intrinsic: "math.log10" },
  log1p: { arity: 1, intrinsic: "math.log1p" },
  log2: { arity: 1, intrinsic: "math.log2" },
  pow: { arity: 2, intrinsic: "math.pow" },
  atan2: { arity: 2, intrinsic: "math.atan2" },
} as const;

export type NumericMathMethod = keyof typeof NUMERIC_MATH_METHODS;

/** (#8402) `Math.random` (§21.3.2.27): no numeric intrinsic, the realm's generator. */
export const MATH_RANDOM = "random";

/**
 * (#8402) The Math members whose call through the function value the realm answers natively: the numeric methods
 * and `random`.
 */
export type RealmMathAlgorithm = NumericMathMethod | typeof MATH_RANDOM;
export const REALM_MATH_ALGORITHMS: readonly RealmMathAlgorithm[] = [
  ...(Object.keys(NUMERIC_MATH_METHODS) as NumericMathMethod[]),
  MATH_RANDOM,
];

/** (#8359) §21.3.2.34: the one Math function whose argument is an iterable, not Numbers. */
export const MATH_SUM_PRECISE = "sumPrecise";

/** (#9126) §21.3.2.18: it takes any number of Numbers, and no numeric intrinsic adds their squares. */
export const MATH_HYPOT = "hypot";

/** The Math functions a call through their function value runs. */
export const MATH_METHODS_CALLED_AS_VALUES = [...REALM_MATH_ALGORITHMS, MATH_HYPOT, MATH_SUM_PRECISE] as const;

/** ECMAScript Math function lengths (§21.3.2), including methods without a numeric intrinsic. */
export const MATH_METHOD_LENGTHS: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(Object.entries(NUMERIC_MATH_METHODS).map(([name, plan]) => [name, plan.arity])),
  [MATH_HYPOT]: 2,
  [MATH_RANDOM]: 0,
  [MATH_SUM_PRECISE]: 1,
});

/**
 * A call's argument values as its method's parameters (§21.3.2): a missing one is `undefined`, read as `nan()`; an
 * extra one is dropped once evaluated.
 */
export function mathParameters<T>(plan: { readonly arity: number }, values: readonly T[], nan: () => T): T[] {
  return Array.from({ length: plan.arity }, (_, i) => values[i] ?? nan());
}

/**
 * The Math functions whose direct call the Prepared front end does not refuse when the realm's numeric plan gives no
 * value, each for its own reason: `pow` has a second arm in the front end (the exponentiation operator's, which takes
 * the operands the plan declines), and (#8359) `sumPrecise`, whose argument is an iterable, and (#9126) `hypot`, which
 * is a loop over its arguments, have no numeric plan at all: their call goes through the realm's function object. A
 * name joins only with such a reason, not because it is a Math function.
 */
export const realmAnswersMathCall = (method: string): boolean =>
  method === "pow" || method === MATH_HYPOT || method === MATH_SUM_PRECISE;
