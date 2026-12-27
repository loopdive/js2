// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's `math` for evaluated programs: calculated now where the numbers are known, else by the typed frontend's. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { toInteger } from "./arithmetic.js";
import { bind, type Call, number } from "./builtins.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { membersOf } from "./iteration.js";
import { operated } from "./operators.js";
import { calledLater } from "./scalars.js";
import { type Signature, takes } from "./signatures.js";
import { bool, float, int, isConstant, type ScalarType, type Value } from "./values.js";

/** `now`: the result for known numbers. */
const calculation = (
  name: string,
  type: ScalarType,
  most: 1 | 2,
  now: (values: readonly number[], at: Node) => Value,
): Signature<Call> =>
  takes([1, most], (run, args, at) => {
    // An object can stand for a number.
    const given = args.map((value) => number(`math.${name}()`, run.special(value, "__float__", [], at) ?? value, at));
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
): Signature<Call> =>
  calculation(name, "float", most, (values, at) => {
    if (!values.every((value) => holds(value) || Number.isNaN(value))) return raise("ValueError", DOMAIN, at);
    const [result, by] = values.map(compute);
    if (values.every(Number.isFinite) && !Number.isFinite(result))
      return raise("OverflowError", "math range error", at);
    if (by === 0) return raise("ZeroDivisionError", "float division by zero", at);
    return float(by === undefined ? result! : result! / by);
  });

const whole = (name: string, cut: (value: number) => number): Signature<Call> =>
  calculation(name, "int", 1, ([value], at) => toInteger(value!, cut, at));

const isPositive = (value: number): boolean => value > 0;

const MATH: Readonly<Record<string, Signature<Call>>> = {
  acos: real("acos", Math.acos, (value) => Math.abs(value) <= 1),
  ceil: whole("ceil", Math.ceil),
  cos: real("cos", Math.cos),
  exp: real("exp", Math.exp, () => true),
  fabs: real("fabs", Math.abs, () => true),
  floor: whole("floor", Math.floor),
  isfinite: calculation("isfinite", "bool", 1, ([value]) => bool(Number.isFinite(value))),
  lgamma: takes(1, (_, __, at) => refuse("math.lgamma is not supported", at)),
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
    ...bind(run, MATH),
    ["pi", float(Math.PI)],
    ["tau", float(2 * Math.PI)],
    ["e", float(Math.E)],
    ["inf", float(Infinity)],
    ["nan", float(NaN)],
  ]);
