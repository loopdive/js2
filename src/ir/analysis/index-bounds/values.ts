// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9238) What an expression's value is claimed to be, in claims about the variables and lengths it is computed from.
 *
 * A bound may be claimed of NaN too, which no comparison contradicts; that an index is no NaN is part of its being an
 * integer. An operator that makes a number of NaN asks for more (`isBoundKept`). Rounding keeps an order between a value
 * and a small integer, so sums are taken for exact. A difference is not: `(n + 1) - n` may be more than 1. Only that of
 * integers is, of which one is small (`isExactDifference`).
 */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { numericLiteralValue } from "../i32-slots.js";
import { isBitwiseOperator } from "../operand-admissibility.js";
import type { IntegerRange } from "../integer-range.js";
import { type Holds, type Linear, type Quantity, slackBefore, ZERO } from "./claims.js";
import { type LinearValues, operatorOf, withoutOffset } from "./linear.js";

/** Sums and differences of integers up to it are exact, and products are finite. */
const FAR = 2 ** 52;

export interface ValueSources {
  /** The number a name holds or the length `a.length` reads, if the proof follows it. */
  readonly quantityOf: (expression: ts.Expression) => Quantity | undefined;
  /** The integers the value lies between, whatever it is computed from. */
  readonly rangeOf: (value: ts.Expression) => IntegerRange | undefined;
  /** The method of the realm's own `Math` that `call` calls. */
  readonly mathMethodOf: (call: ts.CallExpression) => string | undefined;
}

export interface ValueClaims {
  /** `value <= quantity + slack`, where `holds` answers for the place `value` is computed at. */
  readonly isAtMost: (value: ts.Expression, quantity: Quantity, slack: number, holds: Holds) => boolean;
  /** `quantity <= value + slack` */
  readonly isAtLeast: (value: ts.Expression, quantity: Quantity, slack: number, holds: Holds) => boolean;
  /** The value is a finite integer. */
  readonly isInteger: (value: ts.Expression, holds: Holds) => boolean;
}

/** `length` is that of an array: no number of elements is great. */
export function valueClaims(
  { quantityOf, rangeOf, mathMethodOf }: ValueSources,
  { linearsOf, rowsOf }: LinearValues,
  length: Quantity,
): ValueClaims {
  /** The value is NaN, or no further from zero than `FAR`. */
  const isNear = (value: ts.Expression, holds: Holds): boolean =>
    [ZERO, length].some((bound) => isAtMost(value, bound, FAR, holds)) && isAtLeast(value, ZERO, FAR, holds);

  /** What was claimed of the operands of `a - b` holds for the difference: neither has been rounded. */
  const isExactDifference = ({ left, right }: ts.BinaryExpression, holds: Holds): boolean =>
    isInteger(left, holds) && isInteger(right, holds) && isNear(right, holds);

  const isAtMost: ValueClaims["isAtMost"] = (value, greatest, slack, holds) => {
    const node = skipOuterExpressions(value);
    const isKnown = linearsOf(node).some(({ quantity, offset }) =>
      holds({ kind: "order", least: quantity, greatest, slack: slackBefore(slack, offset) }),
    );
    if (isKnown || isPlaceAtMost(node, greatest, slack, holds)) return true;
    const range = rangeOf(node);
    if (range && holds({ kind: "order", least: ZERO, greatest, slack: slack - range.max })) return true;
    const shifted = withoutOffset(node);
    if (shifted) return isAtMost(shifted.value, greatest, slackBefore(slack, shifted.offset), holds);
    const isBelow = (part: ts.Expression, more = 0): boolean => isAtMost(part, greatest, slack + more, holds);
    const isPositive = (part: ts.Expression): boolean => isAtLeast(part, ZERO, 0, holds);
    if (ts.isConditionalExpression(node)) return isBelow(node.whenTrue) && isBelow(node.whenFalse);
    if (ts.isCallExpression(node)) {
      const [first, ...others] = node.arguments;
      switch (first && mathMethodOf(node)) {
        case "floor":
          return isBelow(first!);
        case "trunc":
          return isPositive(first!) && isBelow(first!);
        case "min":
          return node.arguments.some((part) => isBelow(part));
        case "max":
          return [first!, ...others].every((part) => isBelow(part));
        default:
          return false;
      }
    }
    if (!ts.isBinaryExpression(node)) return false;
    const { left, right } = node;
    const divisor = numericLiteralValue(right);
    const most = bitwiseRange(node)?.max;
    if (most !== undefined && holds({ kind: "order", least: ZERO, greatest, slack: slack - most })) return true;
    switch (operatorOf(node)) {
      case ts.SyntaxKind.PlusToken:
        return greatest === ZERO && [left, right].every((part) => isBelow(part, Math.floor(slack / 2) - slack));
      case ts.SyntaxKind.MinusToken: {
        // `a - b <= slack` is `a <= b + slack`.
        const isBelowRight = ({ quantity, offset }: Linear): boolean => isAtMost(left, quantity, slack + offset, holds);
        return (
          (greatest === ZERO && isExactDifference(node, holds) && linearsOf(right).some(isBelowRight)) ||
          (isPositive(right) && isBelow(left))
        );
      }
      case ts.SyntaxKind.SlashToken:
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
      case ts.SyntaxKind.BarToken: {
        const isBoundKept =
          operatorOf(node) === ts.SyntaxKind.SlashToken ||
          holds({ kind: "order", least: ZERO, greatest, slack }) ||
          isInteger(left, holds);
        if (!isBoundKept) return false;
        const sum = halvedSum(node);
        if (sum) return isPositive(left) && sum.every((part) => isBelow(part));
        return makesNoGreater(node) && isPositive(left) && isBelow(left);
      }
      case ts.SyntaxKind.PercentToken: {
        const rest = isInteger(left, holds) && isInteger(right, holds) ? 1 : 0;
        if (divisor === undefined) return isAtLeast(right, ZERO, -1, holds) && isBelow(right, rest);
        return holds({ kind: "order", least: ZERO, greatest, slack: slack - Math.abs(divisor) + rest });
      }
      default:
        return false;
    }
  };

  const isNotNegative = ({ quantity, offset }: Linear, holds: Holds): boolean =>
    holds({ kind: "order", least: ZERO, greatest: quantity, slack: offset }) ||
    (quantity.kind === "product" && offset >= 0 && quantity.factors.every((factor) => isNotNegative(factor, holds)));

  /**
   * (#9337) `row * width + column + offset` is less than `width * height` if the row is less than the height, and the
   * rest is less than the width.
   */
  const isPlaceAtMost = (value: ts.Expression, greatest: Quantity, slack: number, holds: Holds): boolean => {
    const { terms, offset } = sumOf(value);
    if (terms.length > 2) return false;
    return terms.some((start, at) =>
      rowsOf(start).some(({ row, width, sizes }) => {
        const rest = width.offset - 1 - offset;
        const column = terms[1 - at];
        const isInTable = sizes.some(
          ({ size, height }) =>
            holds({ kind: "order", least: size, greatest, slack: slack + 1 }) &&
            isAtMost(row, height.quantity, height.offset - 1, holds),
        );
        if (!isInTable || !isNotNegative(width, holds)) return false;
        if (column) return isAtMost(column, width.quantity, rest, holds);
        return holds({ kind: "order", least: ZERO, greatest: width.quantity, slack: rest });
      }),
    );
  };

  const isAtLeast: ValueClaims["isAtLeast"] = (value, least, slack, holds) => {
    const node = skipOuterExpressions(value);
    const isKnown = linearsOf(node).some(({ quantity, offset }) =>
      least === ZERO
        ? isNotNegative({ quantity, offset: slackBefore(slack, -offset) }, holds)
        : holds({ kind: "order", least, greatest: quantity, slack: slackBefore(slack, -offset) }),
    );
    if (isKnown) return true;
    const range = rangeOf(node);
    if (range && holds({ kind: "order", least, greatest: ZERO, slack: slack + range.min })) return true;
    const shifted = withoutOffset(node);
    if (shifted) return isAtLeast(shifted.value, least, slackBefore(slack, -shifted.offset), holds);
    const isAbove = (part: ts.Expression): boolean => isAtLeast(part, least, slack, holds);
    const isPositive = (part: ts.Expression): boolean => isAtLeast(part, ZERO, 0, holds);
    const isAnyPositive = least === ZERO && slack >= 0;
    if (ts.isConditionalExpression(node)) return isAbove(node.whenTrue) && isAbove(node.whenFalse);
    if (ts.isCallExpression(node)) {
      switch (node.arguments.length > 0 ? mathMethodOf(node) : undefined) {
        case "floor":
        case "trunc":
        case "round":
          return isAnyPositive && isPositive(node.arguments[0]!);
        case "ceil":
          return isAbove(node.arguments[0]!);
        case "min":
          return node.arguments.every(isAbove);
        case "max":
          return node.arguments.some(isAbove);
        case "random":
        case "abs":
          return isAnyPositive;
        default:
          return false;
      }
    }
    if (!ts.isBinaryExpression(node)) return false;
    const { left, right } = node;
    const divisor = numericLiteralValue(right);
    const fewest = bitwiseRange(node)?.min;
    if (fewest !== undefined && holds({ kind: "order", least, greatest: ZERO, slack: slack + fewest })) return true;
    switch (operatorOf(node)) {
      case ts.SyntaxKind.PlusToken:
        return (isPositive(right) && isAbove(left)) || (isPositive(left) && isAbove(right));
      case ts.SyntaxKind.MinusToken: {
        // `0 <= a - b + slack` is `b <= a + slack`.
        return (
          least === ZERO &&
          isExactDifference(node, holds) &&
          linearsOf(left).some(({ quantity, offset }) => isAtMost(right, quantity, offset + slack, holds))
        );
      }
      case ts.SyntaxKind.AsteriskToken:
        return isAnyPositive && isPositive(left) && isPositive(right);
      case ts.SyntaxKind.SlashToken:
        return isAnyPositive && divisor !== undefined && divisor > 0 && isPositive(left);
      case ts.SyntaxKind.PercentToken:
        return isAnyPositive && isPositive(left);
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
      case ts.SyntaxKind.BarToken:
        // ToInt32 makes a negative number of a great one.
        return isAnyPositive && makesNoGreater(node) && isPositive(left) && isAtMost(left, ZERO, 2 ** 31 - 1, holds);
      default:
        return false;
    }
  };

  const isInteger: ValueClaims["isInteger"] = (value, holds) => {
    const node = skipOuterExpressions(value);
    const literal = numericLiteralValue(node);
    if (literal !== undefined) return Number.isInteger(literal);
    const quantity = quantityOf(node);
    if (quantity) return holds({ kind: "integer", variable: quantity });
    if (rangeOf(node)) return true;
    const isWhole = (part: ts.Expression): boolean => isInteger(part, holds);
    if (ts.isConditionalExpression(node)) return isWhole(node.whenTrue) && isWhole(node.whenFalse);
    if (ts.isPrefixUnaryExpression(node))
      return node.operator !== ts.SyntaxKind.ExclamationToken && isWhole(node.operand);
    if (ts.isCallExpression(node)) {
      const method = mathMethodOf(node);
      if (node.arguments.length === 0) return false;
      if (method === "min" || method === "max") return node.arguments.every(isWhole);
      return ["abs", "ceil", "floor", "round", "trunc"].includes(method!) && isWholeOrPart(node.arguments[0]!, isWhole);
    }
    if (!ts.isBinaryExpression(node)) return false;
    const { left, right } = node;
    switch (operatorOf(node)) {
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
        if (!isWhole(left) || !isWhole(right)) return false;
        return (
          [left, right].some((part) => numericLiteralValue(part) !== undefined) ||
          (isNear(left, holds) && isNear(right, holds))
        );
      case ts.SyntaxKind.AsteriskToken:
        return isWhole(left) && isWhole(right) && isNear(left, holds) && isNear(right, holds);
      case ts.SyntaxKind.PercentToken:
        return isWhole(left) && isWhole(right) && isAtLeast(right, ZERO, -1, holds);
      default:
        return isBitwiseOperator(operatorOf(node));
    }
  };

  return { isAtMost, isAtLeast, isInteger };
}

/** The terms of a sum, without the integer literals among them, which `offset` adds up. */
function sumOf(value: ts.Expression): { readonly terms: readonly ts.Expression[]; readonly offset: number } {
  const node = skipOuterExpressions(value);
  const shifted = withoutOffset(node);
  if (shifted) {
    const { terms, offset } = sumOf(shifted.value);
    return { terms, offset: offset + shifted.offset };
  }
  if (!ts.isBinaryExpression(node) || operatorOf(node) !== ts.SyntaxKind.PlusToken) return { terms: [node], offset: 0 };
  const [left, right] = [sumOf(node.left), sumOf(node.right)];
  return { terms: [...left.terms, ...right.terms], offset: left.offset + right.offset };
}

/** `x / k`, `x >> k` or `x | 0`: the value is no greater than an `x` that is not negative. */
function makesNoGreater(node: ts.BinaryExpression): boolean {
  const kind = operatorOf(node);
  const operand = numericLiteralValue(node.right);
  if (operand === undefined) return false;
  if (kind === ts.SyntaxKind.SlashToken) return operand >= 1;
  return kind === ts.SyntaxKind.GreaterThanGreaterThanToken || operand === 0;
}

/** The operands of `a + b` in `(a + b) / 2` and `(a + b) >> 1`, whose value lies between them. */
function halvedSum(node: ts.BinaryExpression): readonly ts.Expression[] | undefined {
  const kind = operatorOf(node);
  const halves =
    kind === ts.SyntaxKind.SlashToken ? 2 : kind === ts.SyntaxKind.GreaterThanGreaterThanToken ? 1 : undefined;
  const sum = skipOuterExpressions(node.left);
  if (halves === undefined || numericLiteralValue(node.right) !== halves || !ts.isBinaryExpression(sum))
    return undefined;
  return sum.operatorToken.kind === ts.SyntaxKind.PlusToken ? [sum.left, sum.right] : undefined;
}

/** An integer, or a finite fraction of one. */
function isWholeOrPart(value: ts.Expression, isWhole: (part: ts.Expression) => boolean): boolean {
  const node = skipOuterExpressions(value);
  if (!ts.isBinaryExpression(node) || operatorOf(node) !== ts.SyntaxKind.SlashToken) return isWhole(node);
  return Math.abs(numericLiteralValue(node.right) ?? 0) >= 1 && isWhole(node.left);
}

/** The values that a bitwise operator can answer, with a literal perhaps, whatever its other operand is. */
function bitwiseRange(node: ts.BinaryExpression): IntegerRange | undefined {
  const kind = operatorOf(node);
  if (!isBitwiseOperator(kind)) return undefined;
  const operand = numericLiteralValue(node.right);
  const count = Number.isInteger(operand) ? operand! : undefined;
  if (kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken) return { min: 0, max: -1 >>> (count ?? 0) };
  const isMask = kind === ts.SyntaxKind.AmpersandToken && count !== undefined && count >= 0 && count < 2 ** 31;
  return isMask ? { min: 0, max: count } : { min: -(2 ** 31), max: 2 ** 31 - 1 };
}
