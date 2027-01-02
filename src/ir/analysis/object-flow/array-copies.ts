// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9888) The code that makes an array of the elements of others: `...` in a literal, and some methods (`array-methods.ts`).
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { ArrayMethod } from "./array-methods.js";
import { type Known, objectsOf } from "./known.js";
import type { AbstractObject } from "./objects.js";

/** `node` makes an array of the elements of `taken`, and perhaps of others. */
export interface ArrayCopy {
  readonly node: ts.ArrayLiteralExpression | ts.CallExpression;
  readonly taken: Known;
}

/** The arrays in `holed`, which can have holes, and those that methods make of them. A literal has no holes of others. */
export function withHoles(
  holed: Iterable<AbstractObject>,
  copies: readonly ArrayCopy[],
  madeAt: ReadonlyMap<ts.Node, readonly AbstractObject[]>,
): ReadonlySet<AbstractObject> {
  const found = new Set(holed);
  for (let before = -1; before < found.size; ) {
    before = found.size;
    for (const { node, taken } of copies)
      if (api.isCallExpression(node) && objectsOf(taken).some((array) => found.has(array)))
        for (const made of madeAt.get(node) ?? []) found.add(made);
  }
  return found;
}

/**
 * Whether a proven array can only give its elements to another one at `node`: an ordinary literal or the ordinary `concat`
 * cannot take them, and any other ordinary array would have a hole where the array `mayLack` an element or holds undefined.
 */
export const needsProvenCopy = (node: ArrayCopy["node"], method: ArrayMethod | undefined, mayLack: boolean): boolean =>
  mayLack || api.isArrayLiteralExpression(node) || method === "concat";
