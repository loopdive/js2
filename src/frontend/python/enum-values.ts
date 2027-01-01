// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The values that the members of an `Enum` have, which are known before the program runs. */
import { refuse } from "./diagnostics.js";
import { MAX_INT } from "./numbers.js";
import type { ArithmeticOperator, Expression, Node } from "./syntax.js";

const CALCULATED: Partial<Record<ArithmeticOperator, (left: bigint, right: bigint) => bigint>> = {
  "+": (left, right) => left + right,
  "-": (left, right) => left - right,
  "*": (left, right) => left * right,
  "|": (left, right) => left | right,
  "&": (left, right) => left & right,
  "^": (left, right) => left ^ right,
  "<<": (left, right) => left << right,
};

/** The int that `value`, a result of `constantOf`, is; undefined for any other value. */
export function intOf(value: Expression): number | undefined {
  if (value.kind === "int") return value.value;
  return value.kind === "negate" && value.operand.kind === "int" ? -value.operand.value : undefined;
}

export function intAt(value: number, { position }: Node): Expression {
  const operand: Expression = { kind: "int", value: Math.abs(value), position };
  return value < 0 ? { kind: "negate", operand, position } : operand;
}

/** The value of `expression` as a literal. `named`: what a name stands for, a member further up. */
export function constantOf(expression: Expression, named: (name: string) => Expression | undefined): Expression {
  const fail = (): never => refuse("the value of a member has to be a constant", expression);
  const inside = (part: Expression): Expression => constantOf(part, named);
  switch (expression.kind) {
    case "int":
      return expression.value > MAX_INT ? fail() : expression;
    case "float":
      return Number.isFinite(expression.value) ? expression : fail();
    case "bool":
    case "str":
    case "none":
      return expression;
    case "name":
      return named(expression.name) ?? fail();
    case "tuple":
      return { ...expression, elements: expression.elements.map(inside) };
    case "negate": {
      const operand = inside(expression.operand);
      const int = intOf(operand);
      if (int !== undefined) return intAt(0 - int, expression);
      return operand.kind === "float" ? { ...expression, operand } : fail();
    }
    case "arithmetic": {
      const [left, right] = [expression.left, expression.right].map((each) => intOf(inside(each)));
      const calculate = CALCULATED[expression.operator];
      if (left === undefined || right === undefined || !calculate) return fail();
      if (expression.operator === "<<" && (right < 0 || right > 53)) return fail();
      const result = Number(calculate(BigInt(left), BigInt(right)));
      return Math.abs(result) > MAX_INT ? fail() : intAt(result, expression);
    }
    default:
      return fail();
  }
}

/** The same text for values that Python calls equal, such as 1, 1.0 and True. */
export function keyOfConstant(value: Expression): string {
  switch (value.kind) {
    case "int":
    case "float":
    case "bool":
      return `${Number(value.value)}`;
    case "negate":
      return `${0 - Number(keyOfConstant(value.operand))}`;
    case "str":
      return JSON.stringify(value.value);
    case "tuple":
      return `(${value.elements.map(keyOfConstant).join()})`;
    default:
      return value.kind;
  }
}

/** The type of the constant `value` as an annotation has it. */
function typeOf(value: Expression): string {
  if (value.kind === "none") return "None";
  if (value.kind === "negate") return typeOf(value.operand);
  if (value.kind !== "tuple") return value.kind;
  if (!value.elements.length) refuse("an empty tuple as the value of a member is not supported", value);
  return `tuple[${value.elements.map(typeOf).join(", ")}]`;
}

/** The one type for all of `values`. */
export function typeOfAll(values: readonly Expression[], at: Node): string {
  const types = new Set(values.map(typeOf));
  if (types.size === 1 && types.has("None")) refuse("an enum whose only value is None is not supported", at);
  return [...types].join(" | ") || "int";
}

/** The constant `value` as Python writes it. `quoted`: the text for a string. */
export function writtenConstant(value: Expression, quoted: (text: string) => string): string {
  switch (value.kind) {
    case "int":
      return `${value.value}`;
    case "float":
      return Number.isInteger(value.value) && value.value < 1e21 ? `${value.value}.0` : `${value.value}`;
    case "bool":
      return value.value ? "True" : "False";
    case "str":
      return quoted(value.value);
    case "negate":
      return `-${writtenConstant(value.operand, quoted)}`;
    case "tuple":
      return `(${value.elements.map((each) => `${writtenConstant(each, quoted)},`).join(" ")})`;
    default:
      return "None";
  }
}
