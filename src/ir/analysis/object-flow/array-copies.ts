// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9888) The code that makes an array of the elements of others: `...` in a literal, and the methods `map` and `slice`.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { type Known, objectsOf } from "./known.js";
import type { AbstractObject } from "./objects.js";

/** `node` makes an array of the elements of `taken`, and perhaps of others. */
export interface ArrayCopy {
  readonly node: ts.ArrayLiteralExpression | ts.CallExpression;
  readonly taken: Known;
}

/** Whether the method makes another array of the elements, and changes nothing itself. */
export const isCopying = (method: string | undefined): boolean => method === "map" || method === "slice";

/** The arrays whose elements a literal or a call of such a method takes. */
export const arraysTakenBy = (node: ArrayCopy["node"]): readonly ts.Expression[] =>
  api.isArrayLiteralExpression(node)
    ? node.elements.filter(api.isSpreadElement).map(({ expression }) => expression)
    : [(node.expression as ts.PropertyAccessExpression).expression];

/** The arrays in `lacking`, which can have holes, and those that `slice` makes of them. A literal has no holes of others. */
export function withHoles(
  lacking: Iterable<AbstractObject>,
  copies: readonly ArrayCopy[],
  madeAt: ReadonlyMap<ts.Node, readonly AbstractObject[]>,
): ReadonlySet<AbstractObject> {
  const found = new Set(lacking);
  for (let before = -1; before < found.size; ) {
    before = found.size;
    for (const { node, taken } of copies)
      if (api.isCallExpression(node) && objectsOf(taken).some((array) => found.has(array)))
        for (const made of madeAt.get(node) ?? []) found.add(made);
  }
  return found;
}

/**
 * Whether a proven array can only give its elements to another one at `node`: an ordinary literal cannot take them, and an
 * ordinary array would have undefined where the array `mayLack` one.
 */
export const needsProvenCopy = (node: ArrayCopy["node"], mayLack: boolean): boolean =>
  mayLack || api.isArrayLiteralExpression(node);
