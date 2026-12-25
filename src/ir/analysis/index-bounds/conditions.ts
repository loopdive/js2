// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What a condition says about variables and lengths where it was met, or where it failed. */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { type Claim, type Holds, type Quantity, ZERO } from "./claims.js";
import type { ValueClaims } from "./values.js";

/** `less < more`, or `less <= more`. */
interface Comparison {
  readonly less: ts.Expression;
  readonly more: ts.Expression;
  readonly isStrict: boolean;
  /** The comparison was true, so neither side was NaN. */
  readonly isMet: boolean;
}

/** The comparisons that surely came out as told when `condition` was `isMet`. */
function* comparisonsOf(condition: ts.Expression, isMet: boolean): Iterable<Comparison> {
  const node = skipOuterExpressions(condition);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    yield* comparisonsOf(node.operand, !isMet);
  if (!ts.isBinaryExpression(node)) return;
  const { left, right } = node;
  const compared = (less: ts.Expression, more: ts.Expression, isStrict: boolean): Comparison =>
    isMet ? { less, more, isStrict, isMet } : { less: more, more: less, isStrict: !isStrict, isMet };
  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken:
      if (isMet !== (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) return;
      yield* comparisonsOf(left, isMet);
      yield* comparisonsOf(right, isMet);
      return;
    case ts.SyntaxKind.LessThanToken:
      yield compared(left, right, true);
      return;
    case ts.SyntaxKind.LessThanEqualsToken:
      yield compared(left, right, false);
      return;
    case ts.SyntaxKind.GreaterThanToken:
      yield compared(right, left, true);
      return;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      yield compared(right, left, false);
      return;
    default:
      return;
  }
}

/** Whether `claim` follows from `condition`, which was `isMet`. `holds` answers for the place before the condition. */
export function followsFromCondition(
  { linear, isAtMost, isAtLeast, isInteger }: ValueClaims,
  condition: ts.Expression,
  isMet: boolean,
  claim: Claim,
  holds: Holds,
): boolean {
  if (claim.kind === "integer") return false;
  const { least, greatest, slack } = claim;
  const isWhole = (quantity: Quantity): boolean =>
    quantity.kind !== "variable" || holds({ kind: "integer", variable: quantity });
  const follows = ({ less, more, isStrict, isMet }: Comparison): boolean => {
    const below = linear(less) ?? linearOfSquare(less);
    if (below?.quantity === least && (isMet || isInteger(more, holds))) {
      const step = isStrict && isWhole(least) && isWhole(greatest) ? 1 : 0;
      if (isAtMost(more, greatest, slack + below.offset + step, holds)) return true;
    }
    const above = linear(more);
    if (above?.quantity !== greatest || !(isMet || isInteger(less, holds))) return false;
    const step = isStrict && isInteger(less, holds) && isWhole(greatest) ? 1 : 0;
    return isAtLeast(less, least, slack - above.offset + step, holds);
  };
  /** `i * i` is no smaller than the integer `i`. */
  const linearOfSquare = (value: ts.Expression) => {
    const node = skipOuterExpressions(value);
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.AsteriskToken) return undefined;
    const [left, right] = [linear(node.left), linear(node.right)];
    const isSquare = left && left.quantity === right?.quantity && left.offset === 0 && right.offset === 0;
    return isSquare && left.quantity !== ZERO && isWhole(left.quantity) ? left : undefined;
  };
  for (const comparison of comparisonsOf(condition, isMet)) if (follows(comparison)) return true;
  return false;
}
