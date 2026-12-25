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
import { type Holds, holdsForSum, isWhole, type Linear, type Quantity, slackBefore, ZERO } from "./claims.js";
import { type LinearValues, operatorOf, withoutOffset } from "./linear.js";
import { isNotNegative, isPlaceAtMost } from "./tables.js";

/** Sums and differences of integers up to it are exact. */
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

/** `length` is that of an array: no number of elements is great. An expression may ask for its parts in many ways. */
export function valueClaims(
  { quantityOf, rangeOf, mathMethodOf }: ValueSources,
  linears: LinearValues,
  length: Quantity,
  mayAsk: () => boolean,
): ValueClaims {
  const { linearsOf } = linears;
  /** The value is NaN, or no further from zero than `FAR`. */
  const isNear = (value: ts.Expression, holds: Holds): boolean =>
    [ZERO, length].some((bound) => isAtMost(value, bound, FAR, holds)) && isAtLeast(value, ZERO, FAR, holds);

  /** The value is NaN, or no further from zero than 2 to this power. */
  const exponentOf = (value: ts.Expression, holds: Holds): number => {
    const node = skipOuterExpressions(value);
    const kind = ts.isBinaryExpression(node) ? operatorOf(node) : undefined;
    const isSum = kind === ts.SyntaxKind.PlusToken || kind === ts.SyntaxKind.MinusToken;
    if (!isSum && kind !== ts.SyntaxKind.AsteriskToken) return isNear(node, holds) ? 53 : Infinity;
    const { left, right } = node as ts.BinaryExpression;
    const exponents = [exponentOf(left, holds), exponentOf(right, holds)] as const;
    return isSum ? Math.max(...exponents) + 1 : exponents[0] + exponents[1];
  };

  /** What was claimed of the operands of `a - b` holds for the difference: neither has been rounded. */
  const isExactDifference = ({ left, right }: ts.BinaryExpression, holds: Holds): boolean =>
    isInteger(left, holds) && isInteger(right, holds) && isNear(right, holds);

  const isAtMost: ValueClaims["isAtMost"] = (value, greatest, slack, holds) => {
    if (!mayAsk()) return false;
    const node = skipOuterExpressions(value);
    const isKnown = linearsOf(node, holds).some(({ quantity, offset }) =>
      holdsForSum({ kind: "order", least: quantity, greatest, slack }, "least", offset, holds),
    );
    if (isKnown || isPlaceAtMost(linears, isAtMost, node, greatest, slack, holds)) return true;
    const range = rangeOf(node);
    if (range && holds({ kind: "order", least: ZERO, greatest, slack: slack - range.max })) return true;
    const shifted = withoutOffset(node);
    if (shifted)
      return (
        isAtMost(shifted.value, greatest, slackBefore(slack, shifted.offset), holds) &&
        (isWhole(greatest, holds) || isInteger(shifted.value, holds))
      );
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
    const scale = scaleOf(node);
    const most = bitwiseRange(node)?.max;
    if (most !== undefined && holds({ kind: "order", least: ZERO, greatest, slack: slack - most })) return true;
    switch (operatorOf(node)) {
      case ts.SyntaxKind.PlusToken:
        return greatest === ZERO && [left, right].every((part) => isBelow(part, Math.floor(slack / 2) - slack));
      case ts.SyntaxKind.MinusToken: {
        // `a - b <= slack` is `a <= b + slack`.
        const isBelowRight = ({ quantity, offset }: Linear): boolean => isAtMost(left, quantity, slack + offset, holds);
        return (
          (greatest === ZERO && isExactDifference(node, holds) && linearsOf(right, holds).some(isBelowRight)) ||
          (isPositive(right) && isBelow(left))
        );
      }
      case ts.SyntaxKind.AsteriskToken:
        // `k * a <= slack` is `a <= slack / k`.
        return (
          scale !== undefined && greatest === ZERO && isAtMost(scale.part, ZERO, Math.floor(slack / scale.times), holds)
        );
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

  const isAtLeast: ValueClaims["isAtLeast"] = (value, least, slack, holds) => {
    if (!mayAsk()) return false;
    const node = skipOuterExpressions(value);
    const isKnown = linearsOf(node, holds).some(({ quantity, offset }) =>
      least === ZERO
        ? isNotNegative({ quantity, offset: slackBefore(slack, -offset) }, holds)
        : holdsForSum({ kind: "order", least, greatest: quantity, slack }, "greatest", offset, holds),
    );
    if (isKnown) return true;
    const range = rangeOf(node);
    if (range && holds({ kind: "order", least, greatest: ZERO, slack: slack + range.min })) return true;
    const shifted = withoutOffset(node);
    if (shifted)
      return (
        isAtLeast(shifted.value, least, slackBefore(slack, -shifted.offset), holds) &&
        (isWhole(least, holds) || isInteger(shifted.value, holds))
      );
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
    const scale = scaleOf(node);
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
          linearsOf(left, holds).some(({ quantity, offset }) => isAtMost(right, quantity, offset + slack, holds))
        );
      }
      case ts.SyntaxKind.AsteriskToken:
        if (scale) return least === ZERO && isAtLeast(scale.part, ZERO, Math.floor(slack / scale.times), holds);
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
    if (!mayAsk()) return false;
    const node = skipOuterExpressions(value);
    const literal = numericLiteralValue(node);
    if (literal !== undefined) return Number.isInteger(literal);
    // First, because no claim is known of a variable that a loop gives the elements of an array.
    if (rangeOf(node)) return true;
    const quantity = quantityOf(node);
    if (quantity) return holds({ kind: "integer", variable: quantity });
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
      case ts.SyntaxKind.AsteriskToken:
        return isWhole(left) && isWhole(right) && (withoutOffset(node) !== undefined || exponentOf(node, holds) < 1024);
      case ts.SyntaxKind.PercentToken:
        return isWhole(left) && isWhole(right) && isAtLeast(right, ZERO, -1, holds);
      default:
        return isBitwiseOperator(operatorOf(node));
    }
  };

  return { isAtMost, isAtLeast, isInteger };
}

/** The other operand of a product with an integer literal above zero. */
function scaleOf(node: ts.BinaryExpression): { readonly part: ts.Expression; readonly times: number } | undefined {
  if (operatorOf(node) !== ts.SyntaxKind.AsteriskToken) return undefined;
  const { left, right } = node;
  const scales = [
    { part: left, times: numericLiteralValue(right) ?? 0 },
    { part: right, times: numericLiteralValue(left) ?? 0 },
  ];
  return scales.find(({ times }) => Number.isInteger(times) && times > 0);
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
export function bitwiseRange(node: ts.BinaryExpression): IntegerRange | undefined {
  const kind = operatorOf(node);
  if (!isBitwiseOperator(kind)) return undefined;
  const operand = numericLiteralValue(node.right);
  const count = Number.isInteger(operand) ? operand! : undefined;
  if (kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken) return { min: 0, max: -1 >>> (count ?? 0) };
  const isMask = kind === ts.SyntaxKind.AmpersandToken && count !== undefined && count >= 0 && count < 2 ** 31;
  return isMask ? { min: 0, max: count } : { min: -(2 ** 31), max: 2 ** 31 - 1 };
}
