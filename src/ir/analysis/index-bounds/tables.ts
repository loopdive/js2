// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9337) Tables in one plain array: `row * width + column` is less than `width * height` if the row is less than the
 * height, and the column less than the width.
 */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { type Holds, isWhole, type Linear, type Quantity, ZERO } from "./claims.js";
import { type LinearValues, operatorOf, type TableRow, withoutOffset } from "./linear.js";
import type { ValueClaims } from "./values.js";

/** Each term is tried for the greatest one. */
const MOST_DIMENSIONS = 4;

export const isNotNegative = ({ quantity, offset }: Linear, holds: Holds): boolean =>
  holds({ kind: "order", least: ZERO, greatest: quantity, slack: offset }) ||
  (quantity.kind === "product" && offset >= 0 && quantity.factors.every((factor) => isNotNegative(factor, holds)));

/**
 * Whether `value` is a place in a table, and so at most `greatest + slack`. Each term of the sum has an integer for its
 * bound, and rounding takes neither the terms nor their sum past that.
 */
export function isPlaceAtMost(
  { rowsOf }: LinearValues,
  isAtMost: ValueClaims["isAtMost"],
  ...[value, greatest, slack, holds]: Parameters<ValueClaims["isAtMost"]>
): boolean {
  const { terms, offset } = sumOf(value);
  const isPlace = (parts: readonly ts.Expression[], most: Quantity, more: number): boolean => {
    const isRow = ({ row, sizes }: TableRow): boolean =>
      sizes.some(
        ({ size, height }) =>
          holds({ kind: "order", least: size, greatest: most, slack: more + 1 }) &&
          isAtMost(row, height.quantity, height.offset - 1, holds) &&
          isWhole(size, holds),
      );
    return parts.some((start, at) =>
      rowsOf(start).some(
        (row) =>
          isRow(row) &&
          isNotNegative(row.width, holds) &&
          isRest(
            parts.filter((_, other) => other !== at),
            row.width,
          ),
      ),
    );
  };
  /** The place in the row, `offset` included. The row may itself be a table. */
  const isRest = (parts: readonly ts.Expression[], width: Linear): boolean => {
    const slack = width.offset - 1 - offset;
    const [column] = parts;
    if (!column) return holds({ kind: "order", least: ZERO, greatest: width.quantity, slack });
    return parts.length === 1
      ? isAtMost(column, width.quantity, slack, holds)
      : isPlace(parts, width.quantity, width.offset - 1);
  };
  return terms.length <= MOST_DIMENSIONS && isPlace(terms, greatest, slack);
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
