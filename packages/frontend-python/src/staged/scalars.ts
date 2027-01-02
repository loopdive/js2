// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on numbers and texts: done now where both are known, otherwise by the residual program. */
import { refuse } from "../diagnostics.js";
import {
  isBitOperator,
  type ArithmeticOperator,
  type ComparisonOperator,
  type Expression,
  type Node,
} from "../syntax.js";
import { calculatedNow, type NumberConstant } from "./arithmetic.js";
import type { Residual } from "./residual.js";
import {
  bool,
  type Constant,
  float,
  int,
  isConstant,
  isNumber,
  type Scalar,
  type ScalarType,
  str,
  typeName,
  type Value,
} from "./values.js";

const isNumberConstant = (value: Value): value is NumberConstant => isConstant(value) && value.kind !== "str";

/** An operation with a neutral number is the other one, if both are integers. */
function neutral(operator: ArithmeticOperator, left: Scalar, right: Scalar): Scalar | undefined {
  if (typeName(left) !== "int" || typeName(right) !== "int") return undefined;
  const isInt = (value: Scalar, wanted: number): boolean => value.kind === "int" && value.value === wanted;
  if (operator === "*" && (isInt(left, 0) || isInt(right, 0))) return int(0);
  if (((operator === "*" || operator === "//") && isInt(right, 1)) || ("+-".includes(operator) && isInt(right, 0)))
    return left;
  return (operator === "*" && isInt(left, 1)) || (operator === "+" && isInt(left, 0)) ? right : undefined;
}

/** Different for any two values that a program can tell apart. */
export const keyOf = (value: Scalar): string =>
  value.kind === "dynamic"
    ? value.name
    : `${value.kind} ${typeof value.value === "string" ? JSON.stringify(value.value) : Object.is(value.value, -0) ? "-0" : value.value}`;

/** A host string holds both text and byte sequences known during translation. */
export function repeated(value: string, count: number | boolean, at: Node): string {
  try {
    return value.repeat(Math.max(0, Number(count)));
  } catch (error) {
    if (error instanceof RangeError) return refuse("the repeated sequence is too large to evaluate", at);
    throw error;
  }
}

const isRepetition = (text: Value, count: Value): boolean => typeName(text) === "str" && typeName(count) === "int";

/** `left operator right` for numbers and texts; undefined for other values. */
export function calculated(
  residual: Residual,
  operator: ArithmeticOperator,
  left: Value,
  right: Value,
  at: Node,
): Scalar | undefined {
  if (isNumberConstant(left) && isNumberConstant(right)) return calculatedNow(operator, left, right, at);
  const [one, two] = [left as Scalar, right as Scalar];
  const isText =
    (typeName(left) === "str" && typeName(right) === "str" && operator === "+") ||
    (operator === "*" && (isRepetition(left, right) || isRepetition(right, left)));
  if (operator === "+" && left.kind === "str" && right.kind === "str") {
    if (/[\ud800-\udbff]$/.test(left.value) && /^[\udc00-\udfff]/.test(right.value))
      return refuse("adjacent surrogate code points cannot share a UTF-16 pair", at);
    return !left.value ? right : !right.value ? left : str(left.value + right.value);
  }
  if (operator === "*") {
    const [text, count] = left.kind === "str" ? [left, right] : [right, left];
    if (text.kind === "str" && (count.kind === "int" || count.kind === "bool"))
      return Number(count.value) === 1 ? text : str(repeated(text.value, count.value, at));
  }
  if (!isText && !(isNumber(left) && isNumber(right))) return undefined;
  if (isBitOperator(operator) && (typeName(left) === "float" || typeName(right) === "float"))
    return refuse(`'${operator}' of a float is not supported`, at);
  const known = neutral(operator, one, two);
  if (known) return known;
  // Products and sums of integers are the same in both orders.
  const isSwapped =
    typeName(one) === "int" && typeName(two) === "int" && "+*".includes(operator) && keyOf(one) > keyOf(two);
  const [first, second] = isSwapped ? [two, one] : [one, two];
  const isInt = operator !== "/" && [one, two].every((value) => typeName(value) !== "float");
  const type: ScalarType = isText ? "str" : isInt ? "int" : "float";
  return residual.once(`${keyOf(first)} ${operator} ${keyOf(second)}`, () =>
    residual.hold(
      type,
      residual.make({ kind: "arithmetic", operator, left: residual.of(first), right: residual.of(second) }),
    ),
  );
}

export function negated(residual: Residual, value: Scalar, at: Node): Scalar {
  if (value.kind === "float") return float(-value.value);
  if (typeName(value) === "float")
    return residual.hold("float", residual.make({ kind: "negate", operand: residual.of(value) }));
  return calculated(residual, "-", int(0), value, at)!;
}

const COMPARE: Readonly<
  Partial<Record<ComparisonOperator, (left: number | string | bigint, right: number | string | bigint) => boolean>>
> = {
  "==": (left, right) => left === right,
  "!=": (left, right) => left !== right,
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
};

/** A comparison of numbers, texts or byte sequences; undefined for other values. */
export function compared(
  residual: Residual,
  operator: ComparisonOperator,
  left: Value,
  right: Value,
): Scalar | undefined {
  const compare = COMPARE[operator];
  if (!compare) return undefined;
  if (left.kind === "wide" || right.kind === "wide") {
    const numeric = (v: Value) =>
      v.kind === "wide"
        ? v.value
        : v.kind === "int" || v.kind === "bool"
          ? BigInt(v.value)
          : v.kind === "float"
            ? Number.isInteger(v.value)
              ? BigInt(v.value)
              : v.value
            : undefined;
    const a = numeric(left),
      b = numeric(right);
    if (a !== undefined && b !== undefined) return bool(compare(a, b));
  }
  if (left.kind === "bytes" && right.kind === "bytes") return bool(compare(left.value, right.value));
  const areNumbers = isNumber(left) && isNumber(right);
  if (!areNumbers && !(typeName(left) === "str" && typeName(right) === "str")) return undefined;
  const [one, two] = [left as Scalar, right as Scalar];
  const comparable = ({ value }: Constant): number | string => (typeof value === "string" ? value : Number(value));
  // Python goes by whole characters, JavaScript by halves of those beyond U+FFFF.
  if (one.kind === "str" && two.kind === "str" && /[\ud800-\udfff]/.test(one.value + two.value)) {
    const [codes, others] = [one, two].map(({ value }) => [...value].map((char) => char.codePointAt(0)!));
    const place = codes!.findIndex((code, index) => code !== others![index]);
    const [first, second] = place < 0 ? [codes!.length, others!.length] : [codes![place]!, others![place] ?? -1];
    return bool(compare(first, second));
  }
  if (isConstant(one) && isConstant(two)) return bool(compare(comparable(one), comparable(two)));
  // Not for a float, which can be nan.
  if (typeName(one) === "int" && keyOf(one) === keyOf(two)) return bool(compare(0, 0));
  return residual.hold(
    "bool",
    residual.make({ kind: "comparison", operands: [residual.of(one), residual.of(two)], operators: [operator] }),
  );
}

/** The result of a function of the typed frontend, such as `int` or `min`, or one of its module `module`. */
export const calledLater = (
  residual: Residual,
  type: ScalarType,
  name: string,
  args: readonly Scalar[],
  module?: string,
): Scalar =>
  residual.once(`${module ?? ""}.${name}(${args.map(keyOf).join()})`, () => {
    const values = args.map((arg): Expression => residual.of(arg));
    return residual.hold(type, module ? residual.callOf(module, name, values) : residual.call(name, values));
  });
