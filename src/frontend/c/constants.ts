// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calculates the expressions of C whose value is known when the program is translated. */
import type { BinaryOperator, Expression, NameExpression, NumberExpression } from "./syntax.js";
import { type ArithmeticType, commonType, type CType, INT, promoted, SIZE, sizeOf } from "./types.js";

export type Constant = Pick<NumberExpression, "type" | "value">;
/** The constant that a name stands for: one of an `enum`, or a `const` variable. */
export type NamedConstants = (name: NameExpression) => Constant | undefined;

/** C compares a scalar to zero. NaN compares unequal, unlike either signed zero. */
export const nonzero = (value: Constant["value"]): boolean => value !== 0 && value !== 0n;

const NO_NAMES: NamedConstants = () => undefined;
const truth = (value: boolean): Constant => ({ type: INT, value: value ? 1n : 0n });

export function constantOf(expression: Expression, names: NamedConstants = NO_NAMES): Constant | undefined {
  switch (expression.kind) {
    case "number":
      return expression;
    case "name":
      return names(expression);
    case "unary": {
      const value = constantOf(expression.value, names);
      return value && unary(expression.operator, value);
    }
    case "binary": {
      const left = constantOf(expression.left, names);
      if (!left) return undefined;
      if (expression.operator === "&&" && !nonzero(left.value)) return truth(false);
      if (expression.operator === "||" && nonzero(left.value)) return truth(true);
      const right = constantOf(expression.right, names);
      return right && binary(expression.operator, left, right);
    }
    case "conditional": {
      const [condition, then, orElse] = [expression.condition, expression.then, expression.else].map((part) =>
        constantOf(part, names),
      );
      if (!condition || !then || !orElse) return undefined;
      return convertedConstant(nonzero(condition.value) ? then : orElse, commonType(then.type, orElse.type));
    }
    case "cast": {
      const value = constantOf(expression.value, names);
      return value && isNumberType(expression.type) ? convertedConstant(value, expression.type) : undefined;
    }
    case "size": {
      const size = "position" in expression.of ? undefined : sizeOf(expression.of);
      return size === undefined ? undefined : { type: SIZE, value: BigInt(size) };
    }
    default:
      return undefined;
  }
}

const isNumberType = (type: CType): type is ArithmeticType => type.kind === "integer" || type.kind === "floating";

export function convertedConstant({ value }: Constant, type: ArithmeticType): Constant {
  if (type.kind === "floating") {
    const number = Number(value);
    return { type, value: type.size === 4 ? Math.fround(number) : number };
  }
  if (type.name === "_Bool") return { type, value: nonzero(value) ? 1n : 0n };
  const whole = typeof value === "bigint" ? value : BigInt(Number.isFinite(value) ? Math.trunc(value) : 0);
  const bits = type.size * 8;
  return { type, value: type.signed ? BigInt.asIntN(bits, whole) : BigInt.asUintN(bits, whole) };
}

function unary(operator: string, operand: Constant): Constant | undefined {
  if (operator === "!") return truth(!nonzero(operand.value));
  const { type, value } = convertedConstant(operand, promoted(operand.type));
  if (operator === "+") return { type, value };
  if (operator === "-") return convertedConstant({ type, value: -value }, type);
  return operator === "~" && typeof value === "bigint" ? convertedConstant({ type, value: ~value }, type) : undefined;
}

function binary(operator: BinaryOperator, left: Constant, right: Constant): Constant | undefined {
  if (operator === "&&" || operator === "||") return truth(nonzero(right.value));
  if (operator === ",") return undefined;
  const isShift = operator === "<<" || operator === ">>";
  const type = isShift ? promoted(left.type) : commonType(left.type, right.type);
  const a = convertedConstant(left, type).value;
  const b = convertedConstant(right, isShift ? promoted(right.type) : type).value;
  const value =
    typeof a === "bigint" && typeof b === "bigint"
      ? ofIntegers(operator, a, b)
      : ofNumbers(operator, Number(a), Number(b));
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? truth(value) : convertedConstant({ type, value }, type);
}

function compared<T extends number | bigint>(operator: BinaryOperator, a: T, b: T): boolean | undefined {
  switch (operator) {
    case "==":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    default:
      return undefined;
  }
}

function ofNumbers(operator: BinaryOperator, a: number, b: number): number | boolean | undefined {
  switch (operator) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    default:
      return compared(operator, a, b);
  }
}

/** A division by zero is no constant. */
function ofIntegers(operator: BinaryOperator, a: bigint, b: bigint): bigint | boolean | undefined {
  switch (operator) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0n ? undefined : a / b;
    case "%":
      return b === 0n ? undefined : a % b;
    case "<<":
      return a << b;
    case ">>":
      return a >> b;
    case "&":
      return a & b;
    case "|":
      return a | b;
    case "^":
      return a ^ b;
    default:
      return compared(operator, a, b);
  }
}
