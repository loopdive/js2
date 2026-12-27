// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Integers of any length (`INTEGER`), where nobody says that they stay short: a number up to ±`MAX_INT`, else a NaN with
 * the address of CPython's object in it (`Integer` in `scripts/cpython-objects/integers.c`). The program calculates with
 * numbers, and a NaN that comes in or a result that is too long takes it to CPython's code. A `range` says that the
 * integer is surely short.
 */
import type { IrValueId } from "../../../ir/core/nodes.js";
import { combined, masked } from "../bits.js";
import type { IntRange, PythonBody, PythonValue } from "../body.js";
import {
  calculated,
  compared,
  constantExponent,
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
import { F64, INTEGER, irTypeOf, isInt, isNumeric, type ValueType } from "../types.js";
import { boxed } from "./conversions.js";
import { comparison } from "./operations.js";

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

/** Each further one needs more code. */
const MAX_LONG_EXPONENT = 1024;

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
  const made = (id: IrValueId): PythonValue => (type === INTEGER ? ownership.own(id, INTEGER) : { type, id });
  if (!first) return made(whenShort(...values.map(asInt)));
  const any = more.reduce((sum, { id }) => builder.emitBinary("f64.add", sum, id, F64), first.id);
  const id = builder.emitIfElseValue(
    isNaNumber(body, any),
    () => ownership.within(whenLong, given),
    () => whenShort(...values.map(asInt)),
    irTypeOf(type),
    "then",
  );
  return made(id);
}

/** Let CPython's function `symbol` calculate a number or an integer. */
function called(body: PythonBody, symbol: string, ...args: readonly PythonValue[]): IrValueId {
  const id = body.runtime!.call(body, symbol, ...args.map(({ id }) => id));
  body.runtime!.requireSuccess(body);
  return id;
}

const long = (body: PythonBody, operator: keyof typeof OPERATIONS, left: PythonValue, right: PythonValue): IrValueId =>
  called(body, OPERATIONS[operator], left, right);

/** `left operator right` for two integers; undefined if the result can be of another type. */
export function calculatedExactly(
  body: PythonBody,
  operator: ArithmeticOperator,
  given: readonly [PythonValue, PythonValue],
  at: Expression,
): PythonValue | undefined {
  const { ownership } = body;
  const [left, right] = [numberOf(body, given[0]), numberOf(body, given[1])];
  switch (operator) {
    case "@":
      return undefined;
    case "**":
      return power(body, left, constantExponent(right, MAX_LONG_EXPONENT), at);
    case "/":
      return split(
        body,
        [left, right],
        "float",
        (a, b) => calculated(body, operator, [a!, b!], at).id,
        () => called(body, "js2_divide", left, right),
      );
    case "+":
    case "-":
    case "*":
      return checked(body, operator, left, right);
    case "<<": {
      const { min, max } = rangeOf(right);
      const constant = min === max ? min : undefined;
      if (constant !== undefined && constant >= 0 && 2 ** constant <= MAX_INT)
        return checked(body, "*", left, intConstant(body, 2 ** constant));
      return ownership.own(long(body, operator, left, right), INTEGER);
    }
    default: {
      const limit = limitOf(operator, right);
      const result = split(
        body,
        [left, right],
        limit ? "int" : INTEGER,
        (a, b) => {
          if (operator === ">>") return combined(body, operator, a!, b!).id;
          if (!isBitOperator(operator)) return calculated(body, operator, [a!, b!], at).id;
          return ownership.within(() => exact(body, operator, a!, b!, masked(body, operator, a!, b!))).id;
        },
        () => long(body, operator, left, right),
        ownership.take([left, right]),
      );
      return limit ? { ...result, range: { min: 0, max: limit } } : result;
    }
  }
}

/** The greatest result, however long the left operand is, if `right` makes sure that all are from 0 to there. */
function limitOf(operator: ArithmeticOperator, right: PythonValue): number | undefined {
  const { min, max } = rangeOf(right);
  return !canBeLong(right) && min > 0 && (operator === "%" || operator === "&") ? max : undefined;
}

const checked = (body: PythonBody, operator: "+" | "-" | "*", left: PythonValue, right: PythonValue): PythonValue =>
  exact(body, operator, left, right, rounded(body, operator, asInt(left), asInt(right)));

/** The number `id`, which came out within `range`, if that is exact, else what CPython says. A NaN goes there too. */
function exact(
  body: PythonBody,
  operator: keyof typeof OPERATIONS,
  left: PythonValue,
  right: PythonValue,
  { id, range }: Pick<PythonValue, "id"> & { readonly range: IntRange },
): PythonValue {
  const { builder, ownership } = body;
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

function power(
  body: PythonBody,
  base: PythonValue,
  exponent: number | undefined,
  at: Expression,
): PythonValue | undefined {
  if (exponent === undefined) return undefined;
  if (!exponent) return intConstant(body, 1);
  const times = (left: PythonValue, right: PythonValue): PythonValue =>
    calculatedExactly(body, "*", [left, right], at)!;
  const raised = (exponent: number): PythonValue => {
    if (exponent === 1) return base;
    const half = raised(exponent >> 1);
    const square = body.ownership.borrowed([half], () => times(half, half));
    return exponent & 1 ? times(square, base) : square;
  };
  return body.ownership.borrowed([base], () => raised(exponent));
}

/** What `integerConstant` takes at a time. */
const LIMB = 2n ** 48n;

/** The integer `value`, which no number holds. */
export function integerConstant(body: PythonBody, value: bigint): PythonValue {
  const make = (start: PythonBody): IrValueId => {
    const calculate = (operator: "+" | "*", left: PythonValue, right: bigint): PythonValue =>
      checked(start, operator, left, intConstant(start, Number(right)));
    const made = (rest: bigint): PythonValue =>
      rest < LIMB
        ? intConstant(start, Number(rest))
        : calculate("+", calculate("*", made(rest / LIMB), LIMB), rest % LIMB);
    return start.ownership.claim(made(value));
  };
  return body.runtime!.constant(body, `int ${value}`, make, INTEGER);
}

/** The comparison of two numbers, one of which can be a long integer. */
export const comparedExactly = (
  body: PythonBody,
  operator: NumberComparison,
  left: PythonValue,
  right: PythonValue,
  at: Node,
): IrValueId =>
  split(
    body,
    [left, right],
    "bool",
    (a, b) => compared(body, operator, a!, b!),
    () => {
      if (![left, right].every(({ type }) => isInt(type)))
        return comparison(body, operator, boxed(body, left, at), boxed(body, right, at)).id;
      const order = body.runtime!.call(body, "js2_compare", left.id, right.id);
      return compared(body, operator, { type: "int", id: order }, intConstant(body, 0));
    },
  ).id;

/** The nearest integer that a number holds exactly. */
export const clampedInteger = (body: PythonBody, value: PythonValue, at: Node): PythonValue =>
  isInteger(value)
    ? split(
        body,
        [value],
        "int",
        (short) => short!.id,
        () =>
          body.choose(
            "int",
            comparedExactly(body, "<", value, intConstant(body, 0), at),
            () => intConstant(body, -MAX_INT).id,
            () => intConstant(body, MAX_INT).id,
          ).id,
      )
    : value;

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
    () => body.callPrelude("_text_of_object", body.runtime!.object(body, "js2_text_of_integer", value.id)).id,
  ).id;

/** `value` as a `float` if it is an integer. */
export const floatOfInteger = (body: PythonBody, value: PythonValue, at: Expression): PythonValue =>
  isInteger(value)
    ? split(
        body,
        [value],
        "float",
        (short) => short!.id,
        () => called(body, "js2_float_of_integer", value),
      )
    : value;

/** The hash of `value`, for a short one what `hash` says. */
export const hashOfInteger = (
  body: PythonBody,
  value: PythonValue,
  hash: (short: PythonValue) => PythonValue,
): PythonValue =>
  split(
    body,
    [value],
    "int",
    (short) => hash(short!).id,
    () => long(body, "%", value, intConstant(body, 2 ** 31 - 1)),
  );

/** `value` as an `int` if it is an integer. A long one raises an exception with the message of `failure`. */
export function shortInteger(body: PythonBody, value: PythonValue, failure = "_integer_too_long"): PythonValue {
  if (canBeLong(value)) body.failIf(isNaNumber(body, value.id), failure);
  return asInt(value);
}
