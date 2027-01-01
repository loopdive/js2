// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's `math` for evaluated programs: calculated now where the numbers are known, else by the typed frontend's. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { requireIndex } from "./indices.js";
import {
  nextAfter,
  mathArguments,
  decompose,
  quantile,
  reduceMath,
  type Reduction,
  special,
} from "./standard/math-reductions.js";
import { floatText } from "./numeric-text.js";
import { asFloat } from "./wide-integers.js";
import { toInteger } from "./arithmetic.js";
import { common, isqrt } from "./math-integers.js";
import { numericMethod } from "./number-conversions.js";
import { bind, type Call } from "./builtins.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { membersOf } from "./iteration.js";
import { operated } from "./operators.js";
import { calledLater } from "./scalars.js";
import { type Signature, takes } from "./signatures.js";
import { bool, float, int, isNumber, isConstant, typeName, type ScalarType, type Value } from "./values.js";

/** `now`: the result for known numbers. */
const calculation = (
  name: string,
  type: ScalarType,
  count: 1 | 2 | readonly [1, 1 | 2],
  now: (values: readonly number[], at: Node) => Value,
): Signature<Call> =>
  takes(count, (run, args, at) => {
    // An object can stand for a number.
    const given = args.map((value) => argument(run, value, at));
    if (given.every(isConstant))
      return now(
        given.map((each) => Number((each as { value: unknown }).value)),
        at,
      );
    return calledLater(run.residual, type, name, given, "math");
  });

const DOMAIN = "math domain error";

/** A float for the numbers that `holds` accepts. */
const real = (
  name: string,
  compute: (value: number) => number,
  holds: (value: number) => boolean = Number.isFinite,
  most: 1 | 2 = 1,
  expected?: string,
): Signature<Call> =>
  calculation(name, "float", [1, most] as const, (values, at) => {
    for (const value of values)
      if (!holds(value) && !Number.isNaN(value))
        return raise("ValueError", expected ? "expected " + expected + ", got " + floatText(value) : DOMAIN, at);
    const [result, by] = values.map(compute);
    if (values.every(Number.isFinite) && !Number.isFinite(result))
      return raise("OverflowError", "math range error", at);
    if (by === 0) return raise("ZeroDivisionError", "float division by zero", at);
    return float(by === undefined ? result! : result! / by);
  });

const whole = (name: string, cut: (value: number) => number): Signature<Call> =>
  takes(1, (run, [value], at) => {
    const result = run.special(value!, "__" + name + "__", [], at);
    if (result) return result;
    // The inherited integer methods are exact, even beyond the precision of a double.
    const raw = value?.kind === "instance" ? (value.scalarValue ?? value) : value!;
    if (raw.kind === "wide" || raw.kind === "split integer" || raw.kind === "int") return raw;
    if (raw.kind === "bool") return int(Number(raw.value));
    if (name === "trunc" && !isNumber(raw))
      return raise("TypeError", "type " + typeName(value!) + " doesn't define __trunc__ method", at);
    const number = argument(run, isNumber(raw) ? raw : value!, at);
    return number.kind === "dynamic"
      ? calledLater(run.residual, "int", name, [number], "math")
      : toInteger(Number(number.value), cut, at);
  });

const isPositive = (value: number): boolean => value > 0;

function argument(run: Evaluator, v: Value, at: Node) {
  const x = numericMethod(run, v, "__float__", at) ?? numericMethod(run, v, "__index__", at) ?? v;
  if (x.kind === "wide") return asFloat(x.value, at);
  if (isNumber(x)) return x;
  return raise("TypeError", "must be real number, not " + typeName(v), at);
}

// Scale towards the desired binade in exact powers of two. Only the last multiplication may round.
function ldexp(x: number, n: number, at: Node): Value {
  if (!Number.isFinite(x) || x === 0) return float(x);
  n = Math.max(-2200, Math.min(n, 2200));
  while (n > 1023) {
    x *= 2 ** 1023;
    n -= 1023;
  }
  while (n < -1022) {
    x *= 2 ** -1022;
    n += 1022;
  }
  const y = x * 2 ** n;
  return Number.isFinite(y) ? float(y) : raise("OverflowError", "math range error", at);
}

const unit = (value: number) => Math.abs(value) <= 1;
const anyReal = () => true;
const gammaDomain = (value: number) => value > 0 || (!Number.isInteger(value) && value !== -Infinity);
const gammaInput = "a noninteger or positive integer";
const unitInput = "a number in range from -1 up to 1";

function reduction(name: Reduction): Signature<Call> {
  return takes(name === "hypot" ? [0, Infinity] : name === "fsum" ? 1 : 2, (run, args, at) => {
    const values = name === "hypot" ? args.map((v) => argument(run, v, at)) : args;
    if (name === "hypot" && values.every(isNumber) && values.some((v) => v.kind === "dynamic"))
      return calledLater(run.residual, "float", name, values, "math");
    return reduceMath(run, name, values, at, (v) => knownReal(run, v, at));
  });
}

export function normalQuantile(run: Evaluator): Value {
  const name = "_normal_dist_inv_cdf";
  const signature = takes(3, undefined);
  return {
    kind: "builtin",
    name,
    self: run.modules.get("_statistics"),
    call(args, at) {
      mathArguments(name, signature, args, at);
      const values = args.values.map((v) => knownReal(run, v, at));
      return quantile(values[0]!, values[1]!, values[2]!, at);
    },
  };
}

function knownReal(run: Evaluator, v: Value, at: Node): number {
  const x = argument(run, v, at);
  if (x.kind === "dynamic") return refuse("math function needs a known number", at);
  return Number(x.value);
}

const MATH: Readonly<Record<string, Signature<Call>>> = {
  nextafter: takes(
    2,
    (run, [a, b], at, keywords) => {
      const x = knownReal(run, a!, at),
        y = knownReal(run, b!, at);
      const steps = keywords.get("steps");
      if (!steps || steps.kind === "none") return nextAfter(x, y, undefined, at);
      const index = requireIndex(run, steps, at);
      if (index.kind === "dynamic") return refuse("math.nextafter needs a known step count", at);
      return nextAfter(x, y, BigInt(index.value), at);
    },
    "steps",
  ),
  frexp: takes(1, (run, [x], at) => decompose(knownReal(run, x!, at))),
  ulp: real("ulp", special("ulp"), anyReal),
  acos: real("acos", Math.acos, unit, 1, unitInput),
  asin: real("asin", Math.asin, unit, 1, unitInput),
  atan: real("atan", Math.atan, anyReal),
  atan2: calculation("atan2", "float", 2, ([y, x]) => float(Math.atan2(y!, x!))),
  acosh: real("acosh", Math.acosh, (x) => x >= 1),
  asinh: real("asinh", Math.asinh, anyReal),
  atanh: real("atanh", Math.atanh, (x) => Math.abs(x) < 1),
  cosh: real("cosh", Math.cosh, anyReal),
  sinh: real("sinh", Math.sinh, anyReal),
  tanh: real("tanh", Math.tanh, anyReal),
  tan: real("tan", Math.tan, Number.isFinite, 1, "a finite input"),
  erf: real("erf", special("erf"), anyReal),
  erfc: real("erfc", special("erfc"), anyReal),
  gamma: real("gamma", special("gamma"), gammaDomain, 1, gammaInput),
  hypot: reduction("hypot"),
  dist: reduction("dist"),
  fsum: reduction("fsum"),
  sumprod: reduction("sumprod"),
  ceil: whole("ceil", Math.ceil),
  cos: real("cos", Math.cos),
  exp: real("exp", Math.exp, anyReal),
  fabs: real("fabs", Math.abs, anyReal),
  floor: whole("floor", Math.floor),
  gcd: common("gcd"),
  lcm: common("lcm"),
  isqrt,
  isclose: takes(
    2,
    (run, [a, b], at, kwargs) => {
      const given = [a!, b!, kwargs.get("rel_tol") ?? float(1e-9), kwargs.get("abs_tol") ?? float(0)].map((x) =>
        argument(run, x, at),
      );
      if (!given.every(isConstant)) {
        const { residual } = run;
        const inputs = given.slice(0, 2).map((v) => residual.of(v));
        const options = ["rel_tol", "abs_tol"].map((name, i) => ({ name, value: residual.of(given[i + 2]!) }));
        return residual.hold("bool", residual.callOf("math", "isclose", inputs, options));
      }
      const [x, y, rel, abs] = given.map((v) => Number(v.value)) as [number, number, number, number];
      if (rel < 0 || abs < 0) return raise("ValueError", "tolerances must be non-negative", at);
      if (x === y) return bool(true);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return bool(false);
      const diff = Math.abs(x - y);
      return bool(diff <= Math.abs(rel * x) || diff <= Math.abs(rel * y) || diff <= abs);
    },
    "rel_tol",
    "abs_tol",
  ),
  isfinite: calculation("isfinite", "bool", 1, ([value]) => bool(Number.isFinite(value))),
  isnan: calculation("isnan", "bool", 1, ([x]) => bool(Number.isNaN(x))),
  isinf: calculation("isinf", "bool", 1, ([x]) => bool(Math.abs(x!) === Infinity)),
  copysign: calculation("copysign", "float", 2, ([a, b]) => {
    const x = Math.abs(a!),
      y = b!;
    if (Number.isNaN(y)) {
      const bits = new DataView(new ArrayBuffer(8));
      bits.setFloat64(0, y);
      return float(bits.getInt8(0) < 0 ? -x : x);
    }
    return float(y < 0 || Object.is(y, -0) ? -x : x);
  }),
  ldexp: takes(2, (run, [a, b], at) => {
    const x = knownReal(run, a!, at);
    if (b?.kind !== "int" && b?.kind !== "bool" && b?.kind !== "wide")
      return raise("TypeError", "Expected an int as second argument to ldexp.", at);
    return ldexp(x, Number(b.value), at);
  }),
  lgamma: real("lgamma", special("lgamma"), (x) => x === -Infinity || gammaDomain(x), 1, gammaInput),
  log: real("log", Math.log, isPositive, 2),
  log2: real("log2", Math.log2, isPositive),
  prod: takes(1, (run, [values], at) =>
    membersOf(run, values!, at).reduce((total, value) => operated(run, "*", total, value, at), int(1)),
  ),
  sin: real("sin", Math.sin),
  sqrt: real("sqrt", Math.sqrt, (value) => value >= 0),
  trunc: whole("trunc", Math.trunc),
};

export const mathModule = (run: () => Evaluator): Map<string, Value> =>
  new Map([
    ...bind(run, MATH, mathArguments),
    ["pi", float(Math.PI)],
    ["tau", float(2 * Math.PI)],
    ["e", float(Math.E)],
    ["inf", float(Infinity)],
    ["nan", float(NaN)],
  ]);
