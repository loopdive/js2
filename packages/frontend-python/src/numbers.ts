// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's numbers. An `int` is an exact `f64`: what would leave ±`MAX_INT` raises OverflowError where Python would go
 * on with a longer integer, and it is never -0. `IntRange` leaves the check out where the bounds rule that out.
 */
import type { IrBinop, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { irIntrinsicFuncRef } from "@loopdive/js2-core/ir/core/callable-bindings.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import { emitNumberRemainder } from "@loopdive/js2-core/ir/numeric/remainder-fast-path.js";
import { FMOD_FN } from "@loopdive/js2-core/shared/contracts/number-remainder-helpers.js";
import type { IntRange, PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import { MATH_MODULE } from "./library.js";
import type { Expression, NumberComparison, NumberOperator } from "./syntax.js";
import { F64 } from "./types.js";

export const MAX_INT = Number.MAX_SAFE_INTEGER;
const ANY_INT: IntRange = { min: -MAX_INT, max: MAX_INT };
/** The highest exponent of `**`, which is translated into products. */
const MAX_EXPONENT = 64;

/** The constant exponent `exponent` if `**` is translated into products for it. */
export function constantExponent(exponent: PythonValue, greatest: number): number | undefined {
  const value = constantInteger(exponent);
  return value !== undefined && covers({ min: 0, max: greatest }, value) ? value : undefined;
}

/** The number that `value` always is. */
export function constantInteger(value: PythonValue): number | undefined {
  const { min, max } = rangeOf(value);
  return min === max ? min : undefined;
}

export const rangeOf = (value: PythonValue): IntRange => value.range ?? ANY_INT;
export const floatConstant = (body: PythonBody, value: number): IrValueId =>
  body.builder.emitConst({ kind: "f64", value }, F64);
export const intConstant = (body: PythonBody, value: number): PythonValue => ({
  type: "int",
  id: floatConstant(body, value),
  range: { min: value, max: value },
});

/** A number or a truth value as the number it counts as. */
export function numberOf(body: PythonBody, value: PythonValue): PythonValue {
  if (value.type !== "bool") return value;
  return {
    type: "int",
    id: body.builder.emitUnary("f64.convert_i32_s", value.id, F64),
    range: { min: 0, max: 1 },
  };
}

export const asFloat = (body: PythonBody, value: PythonValue): PythonValue => ({
  type: "float",
  id: numberOf(body, value).id,
});

const covers = ({ min, max }: IntRange, value: number): boolean => min <= value && value <= max;

function spanning(values: readonly number[]): IntRange {
  return { min: Math.min(...values), max: Math.max(...values) };
}

export const isShort = ({ min, max }: IntRange): boolean => min >= -MAX_INT && max <= MAX_INT;

/** Between which integers the exact results lie. */
const RESULTS = {
  "+": (a: IntRange, b: IntRange) => ({ min: a.min + b.min, max: a.max + b.max }),
  "-": (a: IntRange, b: IntRange) => ({ min: a.min - b.max, max: a.max - b.min }),
  "*": (a: IntRange, b: IntRange) => spanning([a.min * b.min, a.min * b.max, a.max * b.min, a.max * b.max]),
} as const;

/** The integer `id`, an exact or beyond ±`MAX_INT` rounded result within `range`. */
export function checkedInt(body: PythonBody, id: IrValueId, range: IntRange): PythonValue {
  if (isShort(range)) return { type: "int", id, range };
  const { builder } = body;
  const size = builder.emitUnary("f64.abs", id, F64);
  body.failIf(builder.emitBinary("f64.gt", size, floatConstant(body, MAX_INT), irBool()), "_overflow");
  return {
    type: "int",
    id,
    range: {
      min: Math.max(range.min, -MAX_INT),
      max: Math.min(range.max, MAX_INT),
    },
  };
}

/** `left operator right` for two integers: exact if it is within ±`MAX_INT`, else rounded and beyond that. */
export function rounded(
  body: PythonBody,
  operator: keyof typeof BINARY,
  left: PythonValue,
  right: PythonValue,
): { readonly id: IrValueId; readonly range: IntRange } {
  const [a, b] = [rangeOf(left), rangeOf(right)];
  const id = body.builder.emitBinary(BINARY[operator], left.id, right.id, F64);
  const negativeZero = operator === "*" && ((covers(a, 0) && b.min < 0) || (covers(b, 0) && a.min < 0));
  return { id: negativeZero ? withoutNegativeZero(body, id) : id, range: RESULTS[operator](a, b) };
}

export function negated(body: PythonBody, operand: PythonValue): PythonValue {
  if (operand.type === "float")
    return {
      type: "float",
      id: body.builder.emitUnary("f64.neg", operand.id, F64),
    };
  const { min, max } = rangeOf(operand);
  if (min === max) return intConstant(body, 0 - min);
  // Not a negation, which turns 0 into -0.
  const id = body.builder.emitBinary("f64.sub", floatConstant(body, 0), operand.id, F64);
  return { type: "int", id, range: { min: -max, max: -min } };
}

/** `left operator right` for two numbers. */
export function calculated(
  body: PythonBody,
  operator: NumberOperator,
  given: readonly [PythonValue, PythonValue],
  at: Expression,
): PythonValue {
  const left = numberOf(body, given[0]);
  const right = numberOf(body, given[1]);
  if (left.type === "int" && right.type === "int")
    return operator === "**" || operator === "@"
      ? operator === "@"
        ? refuse("'@' of numbers is not supported", at)
        : power(body, left, right, at)
      : INT_OPERATIONS[operator](body, left, right);
  const float = (id: IrValueId): PythonValue => ({ type: "float", id });
  switch (operator) {
    case "+":
    case "-":
    case "*":
      return float(body.builder.emitBinary(BINARY[operator], left.id, right.id, F64));
    case "/":
      return quotient(body, left, right);
    case "//":
      return body.callPrelude("_float_floor_division", float(left.id), float(right.id));
    case "%":
      return body.callPrelude("_float_modulo", float(left.id), float(right.id));
    case "@":
      return refuse("'@' of numbers is not supported", at);
    case "**":
      return body.callLibrary(MATH_MODULE, "_power_of", [float(left.id), float(right.id)], at)!;
  }
}

/**
 * Whether `calculated` takes the operation. `isExact`: not if an integer can come out that is beyond ±`MAX_INT`, else
 * not if that is sure.
 */
export function isCalculable(
  operator: NumberOperator,
  left: PythonValue,
  right: PythonValue,
  isExact: boolean,
): boolean {
  const isFloat = left.type === "float" || right.type === "float";
  const [a, b] = [rangeOf(left), rangeOf(right)];
  if (operator === "**") {
    if (isFloat || constantExponent(right, MAX_EXPONENT) === undefined) return false;
    const base = Math.max(-a.min, a.max);
    return isExact || a.min === a.max ? base ** b.min <= MAX_INT : true;
  }
  if (isFloat || !(operator === "+" || operator === "-" || operator === "*")) return true;
  const result = RESULTS[operator](a, b);
  return isExact ? isShort(result) : result.min <= MAX_INT && result.max >= -MAX_INT;
}

const BINARY = { "+": "f64.add", "-": "f64.sub", "*": "f64.mul" } as const;

type IntOperation = (body: PythonBody, left: PythonValue, right: PythonValue) => PythonValue;

/** The rounded result, or an exception if that is not exact. */
const exactly =
  (operator: keyof typeof BINARY): IntOperation =>
  (body, left, right) => {
    const { id, range } = rounded(body, operator, left, right);
    return checkedInt(body, id, range);
  };

const INT_OPERATIONS: Readonly<Record<Exclude<NumberOperator, "**" | "@">, IntOperation>> = {
  "+": exactly("+"),
  "-": exactly("-"),
  "*": exactly("*"),
  "/": quotient,
  "//": (body, left, right) => {
    refuseZero(body, right);
    const [a, b] = [rangeOf(left), rangeOf(right)];
    // The rounded quotient of two such integers never reaches the next integer, so its floor is exact.
    const id = body.builder.emitUnary("f64.floor", body.builder.emitBinary("f64.div", left.id, right.id, F64), F64);
    const size = Math.max(-a.min, a.max);
    const range = a.min >= 0 && b.min >= 0 ? { min: 0, max: a.max } : { min: -size, max: size };
    return {
      type: "int",
      id: b.min < 0 && covers(a, 0) ? withoutNegativeZero(body, id) : id,
      range,
    };
  },
  "%": (body, left, right) => {
    refuseZero(body, right);
    const { builder } = body;
    const [a, b] = [rangeOf(left), rangeOf(right)];
    const remainder = emitNumberRemainder(
      builder,
      left.id,
      right.id,
      { kind: "direct-i64" },
      irIntrinsicFuncRef(FMOD_FN),
    );
    const range = { min: Math.min(0, b.min + 1), max: Math.max(0, b.max - 1) };
    if (a.min >= 0 && b.min >= 0) return { type: "int", id: remainder, range };
    // The remainder has the sign of the dividend, Python's that of the divisor.
    const wrongSign = builder.emitBinary(
      "f64.lt",
      builder.emitBinary("f64.mul", remainder, right.id, F64),
      floatConstant(body, 0),
      irBool(),
    );
    const { id } = body.choose(
      "int",
      wrongSign,
      () => builder.emitBinary("f64.add", remainder, right.id, F64),
      () => withoutNegativeZero(body, remainder),
    );
    return { type: "int", id, range };
  },
};

const withoutNegativeZero = (body: PythonBody, id: IrValueId): IrValueId =>
  body.builder.emitBinary("f64.add", id, floatConstant(body, 0), F64);

function refuseZero(body: PythonBody, divisor: PythonValue): void {
  if (divisor.type === "int" && !covers(rangeOf(divisor), 0)) return;
  body.failIf(body.builder.emitBinary("f64.eq", divisor.id, floatConstant(body, 0), irBool()), "_division_by_zero");
}

function quotient(body: PythonBody, left: PythonValue, right: PythonValue): PythonValue {
  refuseZero(body, right);
  return {
    type: "float",
    id: body.builder.emitBinary("f64.div", left.id, right.id, F64),
  };
}

function power(body: PythonBody, base: PythonValue, exponent: PythonValue, at: Expression): PythonValue {
  const times =
    constantExponent(exponent, MAX_EXPONENT) ??
    refuse(`the exponent of '**' has to be a constant from 0 to ${MAX_EXPONENT}`, at);
  let result = intConstant(body, 1);
  for (let factor = 0; factor < times; factor++) result = factor === 0 ? base : INT_OPERATIONS["*"](body, result, base);
  return result;
}

const COMPARISONS: Readonly<Record<NumberComparison, IrBinop>> = {
  "==": "f64.eq",
  "!=": "f64.ne",
  "<": "f64.lt",
  "<=": "f64.le",
  ">": "f64.gt",
  ">=": "f64.ge",
};

/** The comparison of two texts by their UTF-16 units. */
export function textsOrdered(
  body: PythonBody,
  operator: NumberComparison,
  left: PythonValue,
  right: PythonValue,
): IrValueId {
  const { builder } = body;
  const order = builder.emitIntrinsic("js.value.string_compare", [left.id, right.id])!;
  const sign = builder.emitUnary("f64.convert_i32_s", order, F64);
  return builder.emitBinary(COMPARISONS[operator], sign, floatConstant(body, 0), irBool());
}

/** The comparison of two numbers. */
export function compared(
  body: PythonBody,
  operator: NumberComparison,
  left: PythonValue,
  right: PythonValue,
): IrValueId {
  const [a, b] = [numberOf(body, left).id, numberOf(body, right).id];
  return body.builder.emitBinary(COMPARISONS[operator], a, b, irBool());
}

/** Whether the number `id` is a NaN. */
export const isNaNumber = (body: PythonBody, id: IrValueId): IrValueId =>
  body.builder.emitBinary("f64.ne", id, id, irBool());

/** Whether the number `id` is an integer that a number holds exactly. */
export const isExact = (body: PythonBody, id: IrValueId): IrValueId =>
  body.builder.emitBinary("f64.le", body.builder.emitUnary("f64.abs", id, F64), floatConstant(body, MAX_INT), irBool());
