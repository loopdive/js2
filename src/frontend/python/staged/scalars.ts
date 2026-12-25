// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Arithmetic on numbers and texts: done now where both are known, otherwise by the residual program. */
import { refuse } from "../diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Expression, Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Residual } from "./residual.js";
import {
  bool,
  type Constant,
  float,
  int,
  isConstant,
  isNumber,
  type None,
  type Scalar,
  type ScalarType,
  str,
  typeName,
  type Value,
} from "./values.js";

type NumberConstant = Exclude<Constant, { kind: "str" }>;
const isNumberConstant = (value: Value): value is NumberConstant => isConstant(value) && value.kind !== "str";

function exact(value: number, at: Node): Constant {
  return Number.isSafeInteger(value) ? int(value + 0) : refuse("an int beyond 2**53 - 1 is not supported", at);
}

/** Python's `left operator right` for two known numbers. */
function calculatedNow(operator: ArithmeticOperator, one: NumberConstant, two: NumberConstant, at: Node): Constant {
  const left = Number(one.value);
  const right = Number(two.value);
  const isFloat = one.kind === "float" || two.kind === "float";
  const number = (value: number): Constant => (isFloat ? float(value) : exact(value, at));
  switch (operator) {
    case "+":
      return number(left + right);
    case "-":
      return number(left - right);
    case "*":
      return number(left * right);
    case "**":
      if (left === 0 && right < 0) return raise("ZeroDivisionError", "zero to a negative power", at);
      if (left < 0 && !Number.isInteger(right)) return refuse("a complex number is not supported", at);
      if (isFloat || right < 0) return float(left ** right);
      // JavaScript's power of floats is not always exact.
      return exact(Math.abs(left) > 1 && right > 53 ? Infinity : Number(BigInt(left) ** BigInt(right)), at);
    case "@":
      return refuse("'@' of numbers is not supported", at);
  }
  if (right === 0) return raise("ZeroDivisionError", isFloat ? "float division by zero" : "division by zero", at);
  if (operator === "/") return float(left / right);
  const remainder = left % right;
  const modulo = remainder !== 0 && remainder < 0 !== right < 0 ? remainder + right : remainder;
  return number(operator === "%" ? modulo : Math.round((left - modulo) / right));
}

/** An operation with a neutral number is the other one, if both are integers. */
function neutral(operator: ArithmeticOperator, left: Scalar, right: Scalar): Scalar | undefined {
  if (typeName(left) !== "int" || typeName(right) !== "int") return undefined;
  const isInt = (value: Scalar, wanted: number): boolean => value.kind === "int" && value.value === wanted;
  if (operator === "*" && (isInt(left, 0) || isInt(right, 0))) return int(0);
  if (((operator === "*" || operator === "//") && isInt(right, 1)) || ("+-".includes(operator) && isInt(right, 0)))
    return left;
  return (operator === "*" && isInt(left, 1)) || (operator === "+" && isInt(left, 0)) ? right : undefined;
}

const keyOf = (value: Scalar): string => (value.kind === "dynamic" ? value.name : `${value.kind} ${value.value}`);

/** `left operator right` for numbers and texts; undefined for other values. */
export function calculated(
  residual: Residual,
  operator: ArithmeticOperator,
  left: Value,
  right: Value,
  at: Node,
): Scalar | undefined {
  if (isNumberConstant(left) && isNumberConstant(right)) return calculatedNow(operator, left, right, at);
  const areTexts = typeName(left) === "str" && typeName(right) === "str" && operator === "+";
  if (areTexts && left.kind === "str" && right.kind === "str") return str(left.value + right.value);
  if (left.kind === "str" && right.kind === "int" && operator === "*")
    return str(left.value.repeat(Math.max(0, right.value)));
  if (!areTexts && !(isNumber(left) && isNumber(right))) return undefined;
  const [one, two] = [left as Scalar, right as Scalar];
  const known = neutral(operator, one, two);
  if (known) return known;
  // Products and sums of integers are the same in both orders.
  const isSwapped =
    typeName(one) === "int" && typeName(two) === "int" && "+*".includes(operator) && keyOf(one) > keyOf(two);
  const [first, second] = isSwapped ? [two, one] : [one, two];
  const isInt = operator !== "/" && [one, two].every((value) => typeName(value) !== "float");
  const type: ScalarType = areTexts ? "str" : isInt ? "int" : "float";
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
  Partial<Record<ComparisonOperator, (left: number | string, right: number | string) => boolean>>
> = {
  "==": (left, right) => left === right,
  "!=": (left, right) => left !== right,
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
};

/** A comparison of numbers or of texts; undefined for other values. */
export function compared(
  residual: Residual,
  operator: ComparisonOperator,
  left: Value,
  right: Value,
): Scalar | undefined {
  const areNumbers = isNumber(left) && isNumber(right);
  if (!areNumbers && !(typeName(left) === "str" && typeName(right) === "str")) return undefined;
  const compare = COMPARE[operator];
  if (!compare) return undefined;
  const [one, two] = [left as Scalar, right as Scalar];
  const comparable = ({ value }: Constant): number | string => (typeof value === "string" ? value : Number(value));
  if (isConstant(one) && isConstant(two)) return bool(compare(comparable(one), comparable(two)));
  // Not for a float, which can be nan.
  if (typeName(one) === "int" && keyOf(one) === keyOf(two)) return bool(compare(0, 0));
  return residual.hold(
    "bool",
    residual.make({ kind: "comparison", operands: [residual.of(one), residual.of(two)], operators: [operator] }),
  );
}

/** The result of a function of the typed frontend, such as `int` or `min`. */
export const calledLater = (residual: Residual, type: ScalarType, name: string, args: readonly Scalar[]): Scalar =>
  residual.once(`${name}(${args.map(keyOf).join()})`, () =>
    residual.hold(
      type,
      residual.call(
        name,
        args.map((arg): Expression => residual.of(arg)),
      ),
    ),
  );

export const isInteger = (value: Value | None): value is Scalar =>
  typeName(value) === "int" || typeName(value) === "bool";
