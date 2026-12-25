// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's numbers. An `int` is an exact `f64`: what would leave ±`MAX_INT` raises OverflowError where Python would go
 * on with a longer integer, and it is never -0. `IntRange` leaves the check out where the bounds rule that out.
 */
import type { IrBinop, IrValueId } from "../../ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../../ir/core/callable-bindings.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { emitNumberRemainder } from "../../ir/numeric/remainder-fast-path.js";
import { FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import type { IntRange, PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Expression, NumberComparison } from "./syntax.js";
import { F64, isNumeric } from "./types.js";

export const MAX_INT = Number.MAX_SAFE_INTEGER;
const ANY_INT: IntRange = { min: -MAX_INT, max: MAX_INT };
/** The highest exponent of `**`, which is translated into products, and of the powers that `<<` and `>>` stand for. */
const MAX_EXPONENT = 64;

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

/** The integer `id`, an exact or beyond ±`MAX_INT` rounded result within `range`. */
export function checkedInt(body: PythonBody, id: IrValueId, range: IntRange): PythonValue {
  if (range.min >= -MAX_INT && range.max <= MAX_INT) return { type: "int", id, range };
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
  operator: ArithmeticOperator,
  given: readonly [PythonValue, PythonValue],
  at: Expression,
): PythonValue {
  const left = numberOf(body, given[0]);
  const right = numberOf(body, given[1]);
  if (left.type === "int" && right.type === "int") return ofInts(body, operator, left, right, at);
  const float = (id: IrValueId): PythonValue => ({ type: "float", id });
  switch (operator) {
    case "+":
    case "-":
    case "*":
      return float(body.builder.emitBinary(BINARY[operator], left.id, right.id, F64));
    case "/":
      return quotient(body, left, right, "_float_division_by_zero");
    case "//":
      return body.callPrelude("_float_floor_division", float(left.id), float(right.id));
    case "%":
      return body.callPrelude("_float_modulo", float(left.id), float(right.id));
    case "**":
      return refuse("'**' is only supported for integers: write a product or math.sqrt", at);
    default:
      return refuse(`'${operator}' of numbers is not supported`, at);
  }
}

function ofInts(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): PythonValue {
  switch (operator) {
    case "**":
      return power(body, left, constantOf(right, "the exponent of '**'", at));
    case "<<":
      return INT_OPERATIONS["*"](body, left, intConstant(body, 2 ** constantOf(right, "what stands behind '<<'", at)));
    case ">>":
      return INT_OPERATIONS["//"](body, left, intConstant(body, 2 ** constantOf(right, "what stands behind '>>'", at)));
    case "@":
    case "&":
    case "^":
    case "|":
      return refuse(`'${operator}' of numbers is not supported`, at);
    default:
      return INT_OPERATIONS[operator](body, left, right);
  }
}

/** The number that `value` always is. */
function constantOf(value: PythonValue, what: string, at: Expression): number {
  const { min, max } = rangeOf(value);
  return min === max && min >= 0 && min <= MAX_EXPONENT
    ? min
    : refuse(`${what} has to be a constant from 0 to ${MAX_EXPONENT}`, at);
}

const BINARY = { "+": "f64.add", "-": "f64.sub", "*": "f64.mul" } as const;

type IntOperation = (body: PythonBody, left: PythonValue, right: PythonValue) => PythonValue;

const INT_OPERATIONS: Readonly<Record<"+" | "-" | "*" | "/" | "//" | "%", IntOperation>> = {
  "+": (body, left, right) => {
    const [a, b] = [rangeOf(left), rangeOf(right)];
    const id = body.builder.emitBinary("f64.add", left.id, right.id, F64);
    return checkedInt(body, id, { min: a.min + b.min, max: a.max + b.max });
  },
  "-": (body, left, right) => {
    const [a, b] = [rangeOf(left), rangeOf(right)];
    const id = body.builder.emitBinary("f64.sub", left.id, right.id, F64);
    return checkedInt(body, id, { min: a.min - b.max, max: a.max - b.min });
  },
  "*": product,
  "/": (body, left, right) => quotient(body, left, right, "_division_by_zero"),
  "//": (body, left, right) => {
    refuseZero(body, right, "_floor_division_by_zero");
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
    refuseZero(body, right, "_modulo_by_zero");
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

function product(body: PythonBody, left: PythonValue, right: PythonValue): PythonValue {
  const [a, b] = [rangeOf(left), rangeOf(right)];
  const id = body.builder.emitBinary("f64.mul", left.id, right.id, F64);
  const negativeZero = (covers(a, 0) && b.min < 0) || (covers(b, 0) && a.min < 0);
  const range = spanning([a.min * b.min, a.min * b.max, a.max * b.min, a.max * b.max]);
  return checkedInt(body, negativeZero ? withoutNegativeZero(body, id) : id, range);
}

const withoutNegativeZero = (body: PythonBody, id: IrValueId): IrValueId =>
  body.builder.emitBinary("f64.add", id, floatConstant(body, 0), F64);

function refuseZero(body: PythonBody, divisor: PythonValue, failure: string): void {
  if (divisor.type === "int" && !covers(rangeOf(divisor), 0)) return;
  body.failIf(body.builder.emitBinary("f64.eq", divisor.id, floatConstant(body, 0), irBool()), failure);
}

function quotient(body: PythonBody, left: PythonValue, right: PythonValue, failure: string): PythonValue {
  refuseZero(body, right, failure);
  return {
    type: "float",
    id: body.builder.emitBinary("f64.div", left.id, right.id, F64),
  };
}

function power(body: PythonBody, base: PythonValue, exponent: number): PythonValue {
  let result = intConstant(body, 1);
  for (let factor = 0; factor < exponent; factor++) result = factor === 0 ? base : product(body, result, base);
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
): PythonValue {
  const { builder } = body;
  const order = builder.emitIntrinsic("js.value.string_compare", [left.id, right.id])!;
  const sign = builder.emitUnary("f64.convert_i32_s", order, F64);
  return { type: "bool", id: builder.emitBinary(COMPARISONS[operator], sign, floatConstant(body, 0), irBool()) };
}

/** The comparison of two numbers. */
export function compared(
  body: PythonBody,
  operator: NumberComparison,
  left: PythonValue,
  right: PythonValue,
): PythonValue {
  const [a, b] = [numberOf(body, left).id, numberOf(body, right).id];
  return { type: "bool", id: body.builder.emitBinary(COMPARISONS[operator], a, b, irBool()) };
}

export const isNumberComparison = (operator: ComparisonOperator): operator is NumberComparison =>
  Object.hasOwn(COMPARISONS, operator);
