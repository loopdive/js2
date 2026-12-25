// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What a condition says about variables and lengths where it was met, or where it failed. */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { type Claim, type Holds, isWhole, type Linear } from "./claims.js";
import type { LinearValues } from "./linear.js";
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
  { isAtMost, isAtLeast, isInteger }: ValueClaims,
  { linearsOf }: LinearValues,
  condition: ts.Expression,
  isMet: boolean,
  claim: Claim,
  holds: Holds,
): boolean {
  if (claim.kind === "integer") return false;
  const { least, greatest, slack } = claim;
  const follows = (comparison: Comparison): boolean => followsFromLess(comparison) || followsFromMore(comparison);
  /** `least + offset < more`, and `more` is small enough. */
  const followsFromLess = ({ less, more, isStrict, isMet }: Comparison): boolean => {
    const below = linearsOf(less, holds)
      .flatMap(withRoot)
      .find(({ quantity }) => quantity === least);
    if (!below || !(isMet || isInteger(more, holds))) return false;
    const { offset } = below;
    const isBelow = (most: number): boolean => isAtMost(more, greatest, most + offset, holds);
    if (isWhole(least, holds))
      return isBelow(isWhole(greatest, holds) ? Math.floor(slack) + (isStrict ? 1 : 0.5) : strictly(isStrict));
    // A sum that was rounded is less than an integer only if the exact one is.
    return offset === 0
      ? isBelow(strictly(isStrict))
      : isStrict && isWhole(greatest, holds) && isBelow(Math.floor(slack + 0.5));
  };
  /** `less < greatest + offset`, and `less` is great enough. */
  const followsFromMore = ({ less, more, isStrict, isMet }: Comparison): boolean => {
    const above = linearsOf(more, holds).find(({ quantity }) => quantity === greatest);
    if (!above || !(isMet || isInteger(less, holds))) return false;
    const isStep = isStrict && isInteger(less, holds);
    const isGreatestWhole = isWhole(greatest, holds);
    if (above.offset !== 0 && !isStep && !isGreatestWhole) return false;
    return isAtLeast(less, least, (isStep && isGreatestWhole ? slack + 1 : strictly(isStrict)) - above.offset, holds);
  };
  /** A strict claim needs one strict comparison. */
  const strictly = (isStrict: boolean): number => (isStrict ? Math.ceil(slack) : slack);
  for (const comparison of comparisonsOf(condition, isMet)) if (follows(comparison)) return true;
  return false;
}

/** `i * i` is no smaller than the integer `i`. */
function withRoot(value: Linear): readonly Linear[] {
  const { quantity, offset } = value;
  if (quantity.kind !== "product" || quantity.factors.length !== 2) return [value];
  const [root, other] = quantity.factors as [Linear, Linear];
  const isSquare = root.quantity === other.quantity && root.offset === 0 && other.offset === 0;
  return isSquare ? [value, { quantity: root.quantity, offset }] : [value];
}
