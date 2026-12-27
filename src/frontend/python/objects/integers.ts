// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Integers of any length (`INTEGER`), where nobody says that they stay short: a number up to ±`MAX_INT`, else a NaN with
 * the address of CPython's object in it (`Integer` in `scripts/cpython-objects/objects.c`). The program calculates with
 * numbers, and a NaN that comes in or a result that is too long takes it to CPython's code. A `range` says that the
 * integer is surely short.
 */
import type { IrValueId } from "../../../ir/core/nodes.js";
import { combined } from "../bits.js";
import type { PythonBody, PythonValue } from "../body.js";
import {
  calculated,
  compared,
  isExact,
  isNaNumber,
  intConstant,
  isShort,
  MAX_INT,
  numberOf,
  rangeOf,
  rounded,
} from "../numbers.js";
import { numberText } from "../runtime-calls.js";
import {
  type ArithmeticOperator,
  type Expression,
  isBitOperator,
  type Node,
  type NumberComparison,
} from "../syntax.js";
import { F64, INTEGER, irTypeOf, isNumeric, type ValueType } from "../types.js";
import { boxed } from "./conversions.js";
import { arithmetic, comparison, text } from "./operations.js";

const OPERATIONS: Readonly<Record<Exclude<ArithmeticOperator, "/" | "**" | "@">, string>> = {
  "+": "js2_add",
  "-": "js2_subtract",
  "*": "js2_multiply",
  "//": "js2_floor_divide",
  "%": "js2_remainder",
  "&": "js2_and",
  "|": "js2_or",
  "^": "js2_xor",
  "<<": "js2_shift_left",
  ">>": "js2_shift_right",
};

/** An exponent up to there is translated into products. */
const MAX_EXPONENT = 64;

export const isInteger = ({ type }: PythonValue): boolean => type === INTEGER;
export const isNumber = (value: PythonValue): boolean => isInteger(value) || isNumeric(value.type);

/** An `int`, or a value that is no integer, as the operations on numbers take it: a long integer is none. */
const asInt = (value: PythonValue): PythonValue => (isInteger(value) ? { ...value, type: "int" } : value);

const canBeLong = (value: PythonValue): boolean => isInteger(value) && !value.range;

/**
 * What `whenShort` answers for `values` as an `int` each, or `whenLong` if one of them is no number. The references
 * `given`, which `take` answered, are for `whenLong`: a number has none.
 */
function split(
  body: PythonBody,
  values: readonly PythonValue[],
  type: ValueType,
  whenShort: (...values: PythonValue[]) => IrValueId,
  whenLong: () => IrValueId,
  given: readonly IrValueId[] = [],
): PythonValue {
  const { builder, ownership } = body;
  const [first, ...more] = values.filter(canBeLong);
  if (!first) return { type, id: whenShort(...values.map(asInt)) };
  const any = more.reduce((sum, { id }) => builder.emitBinary("f64.add", sum, id, F64), first.id);
  const id = builder.emitIfElseValue(
    isNaNumber(body, any),
    () => ownership.within(whenLong, given),
    () => whenShort(...values.map(asInt)),
    irTypeOf(type),
    "then",
  );
  return type === INTEGER ? ownership.own(id, INTEGER) : { type, id };
}

/** Let CPython calculate. */
function long(body: PythonBody, operator: keyof typeof OPERATIONS, left: PythonValue, right: PythonValue): IrValueId {
  const id = body.objects!.call(body, OPERATIONS[operator], left.id, right.id);
  body.objects!.requireSuccess(body);
  return id;
}

/** `left operator right` for two integers; undefined if the result can be of another type. */
export function calculatedExactly(
  body: PythonBody,
  operator: ArithmeticOperator,
  given: readonly [PythonValue, PythonValue],
  at: Expression,
): PythonValue | undefined {
  const { ownership } = body;
  const [left, right] = [numberOf(body, given[0]), numberOf(body, given[1])];
  const { min, max } = rangeOf(right);
  const constant = min === max ? min : undefined;
  switch (operator) {
    case "@":
      return undefined;
    case "**":
      return constant === undefined || constant < 0 || constant > MAX_EXPONENT
        ? undefined
        : power(body, left, constant, at);
    case "/":
      return split(
        body,
        [left, right],
        "float",
        (a, b) => calculated(body, operator, [a!, b!], at).id,
        () => {
          const quotient = arithmetic(body, operator, boxed(body, left, at), boxed(body, right, at), at);
          return body.callPrelude("_float_of_object", quotient).id;
        },
      );
    case "+":
    case "-":
    case "*":
      return checked(body, operator, left, right);
    case "<<":
      if (constant !== undefined && constant >= 0 && 2 ** constant <= MAX_INT)
        return checked(body, "*", left, intConstant(body, 2 ** constant));
      return ownership.own(long(body, operator, left, right), INTEGER);
    default:
      return split(
        body,
        [left, right],
        INTEGER,
        (a, b) =>
          (isBitOperator(operator) ? combined(body, operator, a!, b!) : calculated(body, operator, [a!, b!], at)).id,
        () => long(body, operator, left, right),
        ownership.take([left, right]),
      );
  }
}

/** The number that comes out if that is exact, else what CPython says. A NaN goes there too. */
function checked(body: PythonBody, operator: "+" | "-" | "*", left: PythonValue, right: PythonValue): PythonValue {
  const { builder, ownership } = body;
  const { id, range } = rounded(body, operator, asInt(left), asInt(right));
  const canStart = canBeLong(left) || canBeLong(right);
  if (!canStart && isShort(range)) return { type: "int", id, range };
  const owned = ownership.take([left, right]);
  const result = builder.emitIfElseValue(
    isExact(body, id),
    () => id,
    () => ownership.within(() => long(body, operator, left, right), owned),
    F64,
    "else",
  );
  return ownership.own(result, INTEGER);
}

function power(body: PythonBody, base: PythonValue, exponent: number, at: Expression): PythonValue {
  if (!exponent) return intConstant(body, 1);
  return body.ownership.borrowed([base], () => {
    let result = base;
    for (let factor = 1; factor < exponent; factor++) result = calculatedExactly(body, "*", [result, base], at)!;
    return result;
  });
}

/** The comparison of two numbers, one of which can be a long integer. */
export const comparedExactly = (
  body: PythonBody,
  operator: NumberComparison,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId =>
  split(
    body,
    [left, right],
    "bool",
    (a, b) => compared(body, operator, a!, b!),
    () => comparison(body, operator, boxed(body, left, at), boxed(body, right, at)).id,
  ).id;

/** `abs(value)` for an integer. */
export function sizeOfInteger(body: PythonBody, value: PythonValue, at: Expression): PythonValue {
  const zero = intConstant(body, 0);
  return body.choose(
    INTEGER,
    comparedExactly(body, "<", value, zero, at),
    () => checked(body, "-", zero, value).id,
    () => value.id,
  );
}

export const textOfInteger = (body: PythonBody, value: PythonValue, at: Node): IrValueId =>
  split(
    body,
    [value],
    "str",
    (short) => numberText(body, short!.id),
    () => body.callPrelude("_text_of_object", text(body, boxed(body, value, at), false)).id,
  ).id;

/** `value` as a `float` if it is an integer. */
export const floatOfInteger = (body: PythonBody, value: PythonValue, at: Expression): PythonValue =>
  isInteger(value)
    ? split(
        body,
        [value],
        "float",
        (short) => short!.id,
        () => {
          const id = body.objects!.call(body, "PyLong_AsDouble", boxed(body, value, at).id);
          body.objects!.requireSuccess(body);
          return id;
        },
      )
    : value;

/** `value` as an `int` if it is an integer. A long one raises an exception with the message of `failure`. */
export function shortInteger(body: PythonBody, value: PythonValue, failure = "_integer_too_long"): PythonValue {
  if (canBeLong(value)) body.failIf(isNaNumber(body, value.id), failure);
  return asInt(value);
}
